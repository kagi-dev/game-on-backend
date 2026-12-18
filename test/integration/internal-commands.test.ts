import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { sqsSend } from '../../src/gameplay/dispatch.ts';
import { buildServer } from '../../src/gameplay/server.ts';
import { sessionStore } from '../../src/gameplay/store.ts';
import { startWorker, type Handler } from '../../src/gameplay/worker.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';
import { testQueue } from './queue.ts';

const db = new pg.Pool({ connectionString: roleUrl('gameplay') });
const queue = await testQueue('admission');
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

// Gameplay's server with this file's pool and queue; COMMAND_DEADLINE_MS as given.
function gameplay(deadlineMs = '15000') {
  return buildServer(loadConfig({ ...process.env, COMMAND_DEADLINE_MS: deadlineMs }), { db, send });
}

async function newGame(): Promise<string> {
  const gameId = `wu27b-${randomUUID()}`;
  await sessionStore(db).create({ gameId, ownerUserId: 'user-1', gameCode: 'X01', rulesVersion: '2', configuration: {}, status: 'ACTIVE', engineRecord: { entries: [] } });
  return gameId;
}

const body = (kind = 'FAST', commandId = `cmd-${randomUUID()}`) => ({ commandId, kind, payload: { total: 60 }, baseRevision: 0, context: { turnId: 'turn-1' } });

async function post(app: ReturnType<typeof gameplay>, gameId: string, payload: unknown) {
  const started = Date.now();
  const answer = await app.inject({ method: 'POST', url: `/internal/sessions/${gameId}/commands`, payload: payload as object });
  return { status: answer.statusCode, body: answer.json(), ms: Date.now() - started };
}

const appending: Handler = async (_command, session) => ({ next: { status: 'ACTIVE', engineRecord: { entries: [...(session.engineRecord as { entries: unknown[] }).entries, 'visit'] } } });

test('BE-31 admission answers 200 with the outcome within 500 ms, otherwise 202 pending', async (t) => {
  const worker = startWorker({
    db,
    sqs: queue.sqs,
    queueUrl: queue.queueUrl,
    waitSeconds: 1,
    handlers: { FAST: appending, SLOW: async (command, session) => (await sleep(1000), appending(command, session)) },
  });
  const app = gameplay();
  t.after(async () => {
    await app.close();
    await worker.stop();
  });
  const gameId = await newGame();
  const fast = await post(app, gameId, body('FAST'));
  assert.equal(fast.status, 200, JSON.stringify(fast.body));
  assert.equal(fast.body.status, 'ACCEPTED');
  assert.ok(fast.ms < 500, `200 after ${fast.ms} ms`);
  assert.deepEqual(validateResponse('submitInput', 200, fast.body), { ok: true });

  const slowCommand = body('SLOW');
  const slow = await post(app, gameId, slowCommand);
  assert.equal(slow.status, 202);
  assert.equal(slow.body.status, 'PENDING');
  assert.deepEqual(validateResponse('submitInput', 202, slow.body), { ok: true });
  assert.ok(slow.ms >= 450 && slow.ms < 1000, `202 after ${slow.ms} ms`);
  let later: { status?: string } = {};
  for (const until = Date.now() + 5000; Date.now() < until && later.status !== 'ACCEPTED'; await sleep(100)) {
    later = (await app.inject({ method: 'GET', url: `/internal/sessions/${gameId}/commands/${slowCommand.commandId}` })).json();
  }
  assert.equal(later.status, 'ACCEPTED');
});

test('BE-31 admission answers a repeat, an identity conflict, an unknown game and a malformed body as the contract says', async (t) => {
  const app = gameplay();
  t.after(() => app.close());
  const gameId = await newGame();
  const sent = body();
  const first = await post(app, gameId, sent);
  const again = await post(app, gameId, sent);
  assert.deepEqual([first.status, again.status], [202, 202]);
  assert.deepEqual(again.body, first.body);
  assert.deepEqual(await queue.counts(), { visible: 1, inFlight: 0 });

  const errors = [
    [await post(app, gameId, { ...sent, payload: { total: 61 } }), 409, 'IDENTITY_CONFLICT'],
    [await post(app, `wu27b-${randomUUID()}`, body()), 404, 'NOT_FOUND'],
    [await post(app, gameId, { ...body(), commandId: undefined }), 400, 'INVALID_REQUEST'],
  ] as const;
  for (const [answer, status, code] of errors) {
    assert.equal(answer.status, status, JSON.stringify(answer.body));
    assert.equal(answer.body.code, code);
    assert.deepEqual(validateResponse('submitInput', status, answer.body), { ok: true });
  }
});

test('BE-31 the wait stops at the processing deadline', async (t) => {
  const app = gameplay('200');
  t.after(() => app.close());
  const gameId = await newGame();
  const answer = await post(app, gameId, body());
  assert.equal(answer.status, 202);
  assert.ok(answer.ms < 300, `answered after ${answer.ms} ms`);
});

test('BE-31 the internal status query answers pending, expired and unknown', async (t) => {
  const [app, short] = [gameplay(), gameplay('200')];
  t.after(async () => {
    await app.close();
    await short.close();
  });
  const gameId = await newGame();
  const status = (commandId: string) => app.inject({ method: 'GET', url: `/internal/sessions/${gameId}/commands/${commandId}` });

  const pending = body();
  await post(app, gameId, pending);
  const answer = await status(pending.commandId);
  assert.deepEqual([answer.statusCode, answer.json().status], [200, 'PENDING']);
  assert.deepEqual(validateResponse('getCommandStatus', 200, answer.json()), { ok: true });

  const overdue = body();
  await post(short, gameId, overdue);
  await sleep(250);
  const expired = await status(overdue.commandId);
  assert.deepEqual([expired.statusCode, expired.json().status], [200, 'EXPIRED']);
  assert.deepEqual(validateResponse('getCommandStatus', 200, expired.json()), { ok: true });
  assert.equal((await sessionStore(db).load(gameId))?.revision, 0);

  const unknown = await status(`cmd-${randomUUID()}`);
  assert.deepEqual([unknown.statusCode, unknown.json().code], [404, 'COMMAND_UNKNOWN']);
  assert.deepEqual(validateResponse('getCommandStatus', 404, unknown.json()), { ok: true });
});
