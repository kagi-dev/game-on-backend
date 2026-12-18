import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import pg from 'pg';
import { admit } from '../../src/gameplay/admission.ts';
import { dispatch, sqsSend } from '../../src/gameplay/dispatch.ts';
import { commandStatus } from '../../src/gameplay/outcome.ts';
import { sessionStore } from '../../src/gameplay/store.ts';
import { startWorker, type Handler } from '../../src/gameplay/worker.ts';
import { servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';
import { testQueue } from './queue.ts';

const db = new pg.Pool({ connectionString: roleUrl('gameplay') });
const queue = await testQueue('worker');
const send = sqsSend(queue.sqs, queue.queueUrl);

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  const client = await db.connect();
  await migrate(client, 'gameplay').finally(() => client.release());
});
after(async () => {
  await queue.remove();
  await db.end();
});

async function newGame(): Promise<string> {
  const gameId = `wu27-${randomUUID()}`;
  await sessionStore(db).create({ gameId, ownerUserId: 'user-1', gameCode: 'X01', rulesVersion: '2', configuration: {}, status: 'ACTIVE', engineRecord: { entries: [] } });
  return gameId;
}

// Admits and dispatches commands of one game; returns their ids in dispatch order.
async function sendCommands(gameId: string, kinds: string[], deadlineMs = 15000): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, kind] of kinds.entries()) {
    const commandId = `cmd-${index + 1}-${randomUUID().slice(0, 8)}`;
    await admit(db, { gameId, commandId, kind, payload: { n: index + 1 }, baseRevision: 0, context: {} }, deadlineMs);
    ids.push(commandId);
  }
  await dispatch(db, send, gameId);
  return ids;
}

// The outcomes once every command has one, or what there is after the wait.
async function outcomes(gameId: string, ids: string[], waitMs = 8000) {
  const read = () => Promise.all(ids.map((id) => commandStatus(db, gameId, id)));
  for (const until = Date.now() + waitMs; Date.now() < until; await sleep(50)) {
    if ((await read()).every((status) => status && status.status !== 'PENDING')) break;
  }
  return read();
}

// A handler that appends the command's number to the engine record.
const appending: Handler = async (command, session) => ({
  next: { status: 'ACTIVE', engineRecord: { entries: [...(session.engineRecord as { entries: number[] }).entries, (command.payload as { n: number }).n] } },
});

// A short long poll, so that a test's worker stops quickly.
const run = (handlers: Record<string, Handler>) => startWorker({ db, sqs: queue.sqs, queueUrl: queue.queueUrl, handlers, waitSeconds: 1 });

test("BE-24 two workers handle one game's commands one at a time and in order, and two games side by side", async () => {
  const calls: { gameId: string; n: number; start: number; end: number }[] = [];
  const slow: Handler = async (command, session) => {
    const start = Date.now();
    await sleep(40);
    calls.push({ gameId: command.gameId, n: (command.payload as { n: number }).n, start, end: Date.now() });
    return appending(command, session);
  };
  const workers = [run({ INPUT: slow }), run({ INPUT: slow })];
  try {
    const [a, b] = [await newGame(), await newGame()];
    const kinds = Array.from({ length: 10 }, () => 'INPUT');
    const [idsA, idsB] = await Promise.all([sendCommands(a, kinds), sendCommands(b, kinds)]);
    const results = [...(await outcomes(a, idsA, 20000)), ...(await outcomes(b, idsB, 20000))];
    assert.deepEqual(results.map((status) => status?.status), Array.from({ length: 20 }, () => 'ACCEPTED'));
    for (const gameId of [a, b]) {
      const ofGame = calls.filter((call) => call.gameId === gameId).sort((x, y) => x.start - y.start);
      assert.deepEqual(ofGame.map((call) => call.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      ofGame.slice(1).forEach((call, index) => assert.ok(call.start >= ofGame[index]!.end, `${gameId} calls overlap`));
      assert.deepEqual((await sessionStore(db).load(gameId))?.engineRecord, { entries: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
    }
    const [callsA, callsB] = [a, b].map((gameId) => calls.filter((call) => call.gameId === gameId));
    assert.ok(callsA.some((x) => callsB!.some((y) => x.start < y.end && y.start < x.end)), 'the two games overlap in time');
  } finally {
    await Promise.all(workers.map((worker) => worker.stop()));
  }
});

test('BE-17 a message delivered again after acceptance has no second effect', async () => {
  const worker = run({ INPUT: appending });
  try {
    const gameId = await newGame();
    const [commandId] = await sendCommands(gameId, ['INPUT']);
    assert.equal((await outcomes(gameId, [commandId!]))[0]?.status, 'ACCEPTED');
    // The same command delivered again, as after a visibility timeout that ran out before the delete.
    await send({ groupId: gameId, deduplicationId: `${commandId}-again`, body: JSON.stringify({ gameId, commandId }) });
    for (const until = Date.now() + 8000; Date.now() < until; await sleep(100)) {
      const counts = await queue.counts();
      if (counts.visible === 0 && counts.inFlight === 0) break;
    }
    assert.deepEqual(await queue.counts(), { visible: 0, inFlight: 0 });
    assert.deepEqual(await sessionStore(db).load(gameId).then((session) => [session?.revision, session?.engineRecord]), [1, { entries: [1] }]);
  } finally {
    await worker.stop();
  }
});

test('BE-31 an overdue command expires without calling the handler', async () => {
  let called = 0;
  // The message waits on the queue until the deadline has passed; only then does a worker start.
  const gameId = await newGame();
  const ids = await sendCommands(gameId, ['INPUT'], 50);
  await sleep(80);
  const worker = run({ INPUT: async (command, session) => (called++, appending(command, session)) });
  try {
    const [status] = await outcomes(gameId, ids);
    assert.equal(status?.status, 'EXPIRED');
    assert.deepEqual(validateResponse('submitInput', 200, status), { ok: true });
    assert.equal(called, 0);
    assert.equal((await sessionStore(db).load(gameId))?.revision, 0);
    for (const until = Date.now() + 5000; Date.now() < until && (await queue.counts()).inFlight > 0; await sleep(100));
    assert.deepEqual(await queue.counts(), { visible: 0, inFlight: 0 });
  } finally {
    await worker.stop();
  }
});

test('BE-31 a rejection and a kind without a handler record REJECTED and delete the message', async () => {
  const error = { code: 'INVALID_GAME_INPUT', message: 'Not a valid visit.', retryable: false };
  const worker = run({ INPUT: async () => ({ error }) });
  try {
    const [rejected, unknown] = [await newGame(), await newGame()];
    const [rejectedId] = await sendCommands(rejected, ['INPUT']);
    const [unknownId] = await sendCommands(unknown, ['BULL_OFF']);
    const [first] = await outcomes(rejected, [rejectedId!]);
    const [second] = await outcomes(unknown, [unknownId!]);
    assert.deepEqual(first, { gameId: rejected, commandId: rejectedId, status: 'REJECTED', error });
    assert.equal(second?.status, 'REJECTED');
    assert.equal((second?.error as { code: string } | undefined)?.code, 'UNSUPPORTED_CAPABILITY');
    for (const status of [first, second]) assert.deepEqual(validateResponse('submitInput', 200, status), { ok: true });
    for (const gameId of [rejected, unknown]) assert.equal((await sessionStore(db).load(gameId))?.revision, 0);
    for (const until = Date.now() + 5000; Date.now() < until && (await queue.counts()).inFlight > 0; await sleep(100));
    assert.deepEqual(await queue.counts(), { visible: 0, inFlight: 0 });
  } finally {
    await worker.stop();
  }
});

test('BE-17 a commit against a changed revision leaves the message for another delivery', async () => {
  let read = 0;
  // While the handler works, another writer commits the session: the worker's commit meets a newer revision.
  const racing: Handler = async (command, session) => {
    read++;
    await sessionStore(db).commit(command.gameId, session.revision, { status: 'ACTIVE', engineRecord: { entries: ['other writer'] } });
    return appending(command, session);
  };
  const worker = run({ INPUT: racing });
  const gameId = await newGame();
  const [commandId] = await sendCommands(gameId, ['INPUT']);
  try {
    for (const until = Date.now() + 8000; Date.now() < until && read === 0; await sleep(50));
    await sleep(300);
  } finally {
    await worker.stop();
  }
  assert.equal(read, 1);
  assert.equal((await commandStatus(db, gameId, commandId!))?.status, 'PENDING');
  assert.deepEqual(await sessionStore(db).load(gameId).then((session) => [session?.revision, session?.engineRecord]), [1, { entries: ['other writer'] }]);
  // Not deleted: after the visibility timeout the queue delivers it again.
  const { Messages = [] } = await queue.sqs.send(new ReceiveMessageCommand({ QueueUrl: queue.queueUrl, MaxNumberOfMessages: 1, WaitTimeSeconds: 15 }));
  assert.deepEqual(Messages.map((message) => message.Body), [JSON.stringify({ gameId, commandId })]);
});
