import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { buildServer as buildAccess } from '../../src/access/server.ts';
import { admit } from '../../src/gameplay/admission.ts';
import { botHandler } from '../../src/gameplay/bot.ts';
import { clientAccessDestination } from '../../src/gameplay/destination.ts';
import { sqsSend } from '../../src/gameplay/dispatch.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { publishPass } from '../../src/gameplay/publisher.ts';
import { loadConfig } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { roleUrl, serviceEnv } from './local-env.ts';
import { playground, turn } from './play.ts';
import { testQueue } from './queue.ts';

const field = await playground('feed', { handlers: (handlers, db) => ({ ...handlers, BOT_VISIT: botHandler(db, systemPorts) }) });
// Client access listening, so the publisher's destination reaches its internal route over HTTP.
const accessUrl = await field.access.listen({ host: '127.0.0.1', port: 0 });
const destination = clientAccessDestination(accessUrl);

// getSessionUpdates as an app calls it; every answer is checked against the contract.
async function updates(gameId: string, after?: string, headers = field.auth, app = field.access) {
  const query = after ? `?after=${encodeURIComponent(after)}` : '';
  const answer = await app.inject({ method: 'GET', url: `/api/v1/sessions/${gameId}/updates${query}`, headers });
  assert.deepEqual(validateResponse('getSessionUpdates', answer.statusCode, answer.json()), { ok: true }, answer.body);
  return { status: answer.statusCode, body: answer.json() };
}
const kinds = (items: any[]) => items.map((item) => [item.type, item.outcome?.commandId ?? item.update?.events[0]?.commandId]);

test('BE-37 a first call answers a snapshot with a cursor', async () => {
  const gameId = await field.match();
  const first = await updates(gameId);
  assert.equal(first.status, 200);
  const [snapshot] = first.body.items;
  assert.deepEqual([first.body.items.length, snapshot?.type, snapshot?.session.id, snapshot?.session.status], [1, 'SNAPSHOT', gameId, 'ACTIVE']);
  assert.equal(first.body.nextCursor, snapshot.cursor);
});

test('BE-37 later calls answer the outcomes and changes after the cursor, and an empty page keeps it', async () => {
  const gameId = await field.match(undefined, { bot: 10 });
  await publishPass(field.db, destination, gameId);
  const cursor = (await updates(gameId)).body.nextCursor;
  const human = await field.input(gameId, turn('T20', 'T20', 'T20'));
  await field.idle(gameId);
  const bot = (await field.db.query(`SELECT command_id FROM gameplay.commands WHERE game_id = $1 AND kind = 'BOT_VISIT'`, [gameId])).rows[0].command_id;
  await publishPass(field.db, destination, gameId);

  const page = await updates(gameId, cursor);
  assert.deepEqual(kinds(page.body.items), [
    ['STATE_CHANGED', human.body.commandId],
    ['COMMAND_OUTCOME', human.body.commandId],
    ['STATE_CHANGED', bot],
    ['COMMAND_OUTCOME', bot],
  ]);
  const empty = await updates(gameId, page.body.nextCursor);
  assert.deepEqual(empty.body, { items: [], nextCursor: page.body.nextCursor });
});

test('BE-37 every instance serves the same feed', async () => {
  const gameId = await field.match();
  const cursor = (await updates(gameId)).body.nextCursor;
  await field.input(gameId, turn('T20', 'T20', 'T20'));
  await publishPass(field.db, destination, gameId);
  const secondDb = new pg.Pool({ connectionString: roleUrl('access') });
  const second = buildAccess(loadConfig(field.accessEnv), { db: secondDb });
  try {
    const [one, two] = [await updates(gameId, cursor), await updates(gameId, cursor, field.auth, second)];
    assert.ok(one.body.items.length >= 2, JSON.stringify(one.body));
    assert.deepEqual(two.body, one.body);
  } finally {
    await second.close();
    await secondDb.end();
  }
});

test('BE-37 a record delivered twice is in the feed once, and an unknown cursor asks for a resync', async () => {
  const gameId = await field.match();
  const cursor = (await updates(gameId)).body.nextCursor;
  await field.input(gameId, turn('T20', 'T20', 'T20'));
  const records = (await field.db.query(`SELECT seq::int, event_id AS "eventId", kind, revision::int, payload FROM gameplay.publications WHERE game_id = $1 ORDER BY seq`, [gameId])).rows;
  await destination.deliver(gameId, records);
  await destination.deliver(gameId, records);
  // Nothing was delivered before the first cursor, so after it the feed holds exactly these records, each once.
  const page = await updates(gameId, cursor);
  assert.ok(records.length >= 2, JSON.stringify(records));
  assert.deepEqual(page.body.items.map((item: any) => item.eventId), records.map((record) => record.eventId), 'each record once, in order');

  // The route answers each record's entry; delivered again, the same, existing entries.
  const post = async () => {
    const answer = await field.access.inject({ method: 'POST', url: `/internal/feed/${gameId}`, payload: { records } });
    return [answer.statusCode, answer.body ? answer.json() : { entries: [] }];
  };
  const [first, again] = [await post(), await post()];
  assert.deepEqual(first, again);
  assert.deepEqual(first[1].entries.map((entry: any) => entry.eventId), records.map((record) => record.eventId));
  assert.deepEqual(first[1].entries.map((entry: any) => entry.cursor), page.body.items.map((item: any) => item.cursor), 'the entries already in the feed');

  const resync = { items: [{ type: 'RESYNC_REQUIRED', gameId, reason: 'CURSOR_EXPIRED' }], nextCursor: null };
  const other = await field.match();
  assert.deepEqual((await updates(gameId, (await updates(other)).body.nextCursor)).body, resync, "another game's cursor");
  assert.deepEqual((await updates(gameId, 'not-a-cursor')).body, resync, 'an unknown cursor');

  // Feed content that does not hold to the contract never goes out: the page is answered as unavailable.
  const broken = await field.match();
  const start = (await updates(broken)).body.nextCursor;
  await field.accessDb.query(`INSERT INTO access.feed (game_id, seq, event_id, kind, revision, payload) VALUES ($1, 1, $2, 'STATE_CHANGED', 1, '{}')`, [broken, `broken-${randomUUID()}`]);
  const refused = await updates(broken, start);
  assert.deepEqual([refused.status, refused.body.code], [503, 'DEPENDENCY_UNAVAILABLE']);
});

test("BE-13 another user cannot read a game's updates", async () => {
  const gameId = await field.match();
  const answer = await updates(gameId, undefined, field.otherAuth);
  assert.deepEqual([answer.status, answer.body.code], [404, 'NOT_FOUND']);
  const withCursor = await updates(gameId, (await updates(gameId)).body.nextCursor, field.otherAuth);
  assert.deepEqual([withCursor.status, withCursor.body.code], [404, 'NOT_FOUND']);
});

// The worker process as `npm run start:gameplay-worker` runs it, on a queue of its own, with or without the setting.
const workerMain = fileURLToPath(new URL('../../src/gameplay/worker-main.ts', import.meta.url));
function startWorkerProcess(queueUrl: string, clientAccessUrl: string) {
  const env = { ...process.env, ...serviceEnv('gameplay'), GAMEPLAY_QUEUE_URL: queueUrl, CLIENT_ACCESS_INTERNAL_URL: clientAccessUrl };
  const child = spawn(process.execPath, [workerMain], { env });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return {
    output: () => output,
    stop: () => new Promise<void>((resolve) => (child.exitCode !== null ? resolve() : (child.once('exit', () => resolve()), child.kill('SIGTERM')))),
  };
}
const queues: { remove(): Promise<void> }[] = [];
after(async () => Promise.all(queues.map((queue) => queue.remove())));

// An input admitted and sent to the worker's own queue, so only that worker can handle it.
async function inputFor(gameId: string, queue: Awaited<ReturnType<typeof testQueue>>) {
  const now = await field.view(gameId);
  const command = { gameId, commandId: `cmd-${randomUUID()}`, kind: 'INPUT', payload: turn('T20', 'T20', 'T20'), baseRevision: now.revision, context: now.currentTurn.context };
  await admit(field.db, command, 15000);
  await sqsSend(queue.sqs, queue.queueUrl)({ groupId: gameId, deduplicationId: command.commandId, body: JSON.stringify({ gameId, commandId: command.commandId }) });
  return command.commandId;
}
const statusOf = async (gameId: string, commandId: string) =>
  (await field.db.query('SELECT status FROM gameplay.commands WHERE game_id = $1 AND command_id = $2', [gameId, commandId])).rows[0]?.status;

test('BE-41 the worker starts the publisher with Client access as its destination, or warns without the setting', async () => {
  // With the setting: the worker's own publisher brings the outcome into the feed; no test calls the publisher.
  const queue = await testQueue('feed-worker');
  queues.push(queue);
  const gameId = await field.match();
  const cursor = (await updates(gameId)).body.nextCursor;
  const worker = startWorkerProcess(queue.queueUrl, accessUrl);
  let commandId = '';
  let delivered = false;
  try {
    commandId = await inputFor(gameId, queue);
    for (let i = 0; !delivered && i < 150; i++, await sleep(200)) delivered = kinds((await updates(gameId, cursor)).body.items).some(([type, id]) => type === 'COMMAND_OUTCOME' && id === commandId);
  } finally {
    await worker.stop();
  }
  assert.ok(delivered, `the outcome reaches the feed: ${worker.output().slice(-500)}`);

  // Without the setting: a warning at start, and inputs are still accepted.
  const bare = await testQueue('feed-bare');
  queues.push(bare);
  const quiet = startWorkerProcess(bare.queueUrl, '');
  let status: string | undefined;
  try {
    const next = await inputFor(gameId, bare);
    for (let i = 0; status !== 'ACCEPTED' && i < 100; i++, await sleep(200)) status = await statusOf(gameId, next);
  } finally {
    await quiet.stop();
  }
  assert.equal(status, 'ACCEPTED');
  assert.match(quiet.output(), /CLIENT_ACCESS_INTERNAL_URL/, 'one clear warning');
});
