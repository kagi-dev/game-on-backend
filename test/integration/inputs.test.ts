import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { buildServer as buildAccess } from '../../src/access/server.ts';
import { sqsSend } from '../../src/gameplay/dispatch.ts';
import { inputHandler } from '../../src/gameplay/inputs.ts';
import { lifecycleHandler } from '../../src/gameplay/lifecycle.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { buildServer as buildGameplay } from '../../src/gameplay/server.ts';
import { startWorker } from '../../src/gameplay/worker.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl, serviceEnv } from './local-env.ts';
import { testQueue } from './queue.ts';

const gameplayDb = new pg.Pool({ connectionString: roleUrl('gameplay') });
const accessDb = new pg.Pool({ connectionString: roleUrl('access') });
const queue = await testQueue('inputs');

// Gameplay on a free port with its worker for session commands and inputs, counting the requests that reach it.
const gameplay = buildGameplay(loadConfig(serviceEnv('gameplay')), { db: gameplayDb, send: sqsSend(queue.sqs, queue.queueUrl) });
let gameplayCalls = 0;
gameplay.addHook('onRequest', async () => void gameplayCalls++);
const gameplayUrl = await gameplay.listen({ host: '127.0.0.1', port: 0 });
const worker = startWorker({
  db: gameplayDb,
  sqs: queue.sqs,
  queueUrl: queue.queueUrl,
  waitSeconds: 1,
  handlers: { SESSION_COMMAND: lifecycleHandler(systemPorts), INPUT: inputHandler(systemPorts) },
});
const TOKEN = `token-${randomUUID().slice(0, 8)}`;
const app = buildAccess(loadConfig({ ...serviceEnv('access'), GAMEPLAY_INTERNAL_URL: gameplayUrl, IDENTITY_MODE: 'dev', DEV_TOKENS: `${TOKEN}:player-${TOKEN}` }), { db: accessDb });
const AUTH = { authorization: `Bearer ${TOKEN}` };

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  for (const [db, service] of [[gameplayDb, 'gameplay'], [accessDb, 'access']] as const) {
    const client = await db.connect();
    await migrate(client, service).finally(() => client.release());
  }
});
after(async () => {
  await app.close();
  await worker.stop();
  await gameplay.close();
  await queue.remove();
  await Promise.all([gameplayDb.end(), accessDb.end()]);
});

type Answer = { status: number; body: Record<string, any> };
const view = async (gameId: string) => (await app.inject({ method: 'GET', url: `/api/v1/sessions/${gameId}`, headers: AUTH })).json();

// A command through /api/v1, then getCommandStatus until it has an outcome; every answer checked against the contract.
async function send(gameId: string, path: 'commands' | 'inputs', body: Record<string, unknown>): Promise<Answer> {
  const sent = await app.inject({ method: 'POST', url: `/api/v1/sessions/${gameId}/${path}`, headers: AUTH, payload: body });
  let answer: Answer = { status: sent.statusCode, body: sent.json() };
  const operationId = path === 'inputs' ? 'submitInput' : 'submitSessionCommand';
  assert.deepEqual(validateResponse(operationId, answer.status, answer.body), { ok: true }, JSON.stringify(answer));
  for (const until = Date.now() + 8000; answer.status === 202 && Date.now() < until; await sleep(100)) {
    const status = await app.inject({ method: 'GET', url: `/api/v1/sessions/${gameId}/commands/${body.commandId}`, headers: AUTH });
    answer = { status: status.json().status === 'PENDING' ? 202 : status.statusCode, body: status.json() };
  }
  return answer;
}

// A started manual match of a SELF and a GUEST, the SELF throwing first.
async function match(configuration = { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } }) {
  const setup = { game: 'X01', configuration, participantMode: 'INDIVIDUAL', inputMethod: 'MANUAL', competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'GUEST', name: 'Ann' }] }] };
  const created = await app.inject({ method: 'POST', url: '/api/v1/sessions', headers: { ...AUTH, 'idempotency-key': `key-${randomUUID()}` }, payload: setup });
  const session = created.json();
  const [self] = session.competitors;
  const lifecycle = async (command: Record<string, unknown>) =>
    send(session.id, 'commands', { commandId: `cmd-${randomUUID()}`, baseRevision: (await view(session.id)).revision, ...command });
  assert.equal((await lifecycle({ action: 'SET_FIRST_THROWER', competitorId: self.id, throwerId: self.members[0].id })).body.status, 'ACCEPTED');
  assert.equal((await lifecycle({ action: 'START' })).body.status, 'ACCEPTED');
  return session.id as string;
}

const turn = (...beds: string[]) => ({ type: 'MANUAL_TURN', darts: beds.map((bed) => (bed === 'BOUNCE' ? { type: 'BOUNCE_OUT' } : { type: 'BOARD_HIT', bed })) });
const TOTAL_60 = { type: 'VISIT_SCORE', total: 60, dartsThrown: 3, outcome: 'NORMAL', checkoutAttempts: 0 };

// An input in the current context, or in the context given.
async function input(gameId: string, input: object, context?: object, commandId = `cmd-${randomUUID()}`) {
  const now = await view(gameId);
  return send(gameId, 'inputs', { commandId, baseRevision: now.revision, context: context ?? now.currentTurn.context, input });
}
const remaining = async (gameId: string) => Object.values((await view(gameId)).state.competitors).map((progress: any) => progress.remaining);
const inputsOf = async (gameId: string) => Number((await gameplayDb.query('SELECT count(*) FROM gameplay.inputs WHERE game_id = $1', [gameId])).rows[0].count);

test('BE-23 a manual turn is scored by the engine and moves the turn on', async () => {
  const gameId = await match();
  const before = await view(gameId);
  const answer = await input(gameId, turn('T20', 'T20', 'T20'));
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual([answer.body.status, typeof answer.body.acceptedInputId, answer.body.revision], ['ACCEPTED', 'string', before.revision + 1]);
  const after = await view(gameId);
  assert.equal(after.state.competitors[before.currentTurn.context.competitorId].remaining, 321);
  assert.notEqual(after.currentTurn.context.competitorId, before.currentTurn.context.competitorId);
});

test('BE-32 a turn sent in an old or wrong context is STALE_CONTEXT and changes nothing', async () => {
  const gameId = await match();
  const old = (await view(gameId)).currentTurn.context;
  assert.equal((await input(gameId, turn('T20', 'T20', 'T20'), old)).body.status, 'ACCEPTED');
  const scored = await remaining(gameId);
  const late = await input(gameId, turn('T20', 'T20', 'T20'), old);
  assert.deepEqual([late.body.status, late.body.error?.code], ['REJECTED', 'STALE_CONTEXT']);
  assert.deepEqual(await remaining(gameId), scored);

  // The guest is to throw now; a turn naming the other competitor in the current turn is not its turn.
  const current = (await view(gameId)).currentTurn.context;
  const wrong = await input(gameId, turn('S1', 'S1', 'S1'), { ...current, competitorId: old.competitorId, throwerId: old.throwerId });
  assert.deepEqual([wrong.body.status, wrong.body.error?.code], ['REJECTED', 'STALE_CONTEXT']);
  assert.deepEqual(await remaining(gameId), scored);
});

test('BE-23 an incomplete turn is rejected whole, and a single finish under double out is a bust', async () => {
  const gameId = await match({ startScore: 101, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } });
  const before = await view(gameId);
  // Two darts that neither bust nor finish leave the visit open.
  const incomplete = await input(gameId, turn('S1', 'S1'));
  assert.deepEqual([incomplete.body.status, incomplete.body.error?.code], ['REJECTED', 'INVALID_GAME_INPUT']);
  assert.equal(await inputsOf(gameId), 0);
  assert.deepEqual((await view(gameId)).state, before.state);

  // 101 - 60 - 21 = 20, then S20 reaches 0 on a single: a bust under double out, so the score goes back to 101.
  const bust = await input(gameId, turn('T20', 'T7', 'S20'));
  assert.equal(bust.body.status, 'ACCEPTED', JSON.stringify(bust.body));
  const after = await view(gameId);
  assert.equal(after.state.competitors[before.currentTurn.context.competitorId].remaining, 101);
  assert.notEqual(after.currentTurn.context.competitorId, before.currentTurn.context.competitorId);
});

test('BE-17 a turn sent twice scores once', async () => {
  const gameId = await match();
  const now = await view(gameId);
  const body = { commandId: `cmd-${randomUUID()}`, baseRevision: now.revision, context: now.currentTurn.context, input: turn('T20', 'T20', 'T20') };
  const first = await send(gameId, 'inputs', body);
  const again = await send(gameId, 'inputs', body);
  assert.deepEqual([first.body.status, again.body], ['ACCEPTED', first.body]);
  assert.equal(await inputsOf(gameId), 1);
  assert.equal((await view(gameId)).state.competitors[now.currentTurn.context.competitorId].remaining, 321);
});

test('BE-23 a match is played to its end through submitInput', async () => {
  const gameId = await match({ startScore: 101, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } });
  const last = (await view(gameId)).currentTurn.context;
  assert.equal((await input(gameId, turn('T20', 'S1', 'D20'))).body.status, 'ACCEPTED');
  const ended = await view(gameId);
  assert.deepEqual([ended.status, ended.phase], ['COMPLETED', 'COMPLETE']);
  const further = await input(gameId, turn('S1', 'S1', 'S1'), last);
  assert.deepEqual([further.body.status, further.body.error?.code], ['REJECTED', 'INVALID_GAME_INPUT']);
});

test('BE-02 submitInput refuses a body outside the contract and an input type not yet supported', async () => {
  const gameId = await match();
  const now = await view(gameId);
  const before = gameplayCalls;
  const outside = await app.inject({ method: 'POST', url: `/api/v1/sessions/${gameId}/inputs`, headers: AUTH, payload: { commandId: 'cmd-1', baseRevision: now.revision, context: now.currentTurn.context, input: { type: 'DART' } } });
  assert.deepEqual([outside.statusCode, outside.json().code], [400, 'INVALID_REQUEST']);
  assert.deepEqual(validateResponse('submitInput', 400, outside.json()), { ok: true });
  assert.equal(gameplayCalls, before, 'Gameplay is not reached');

  // An intent confirmation waits for its own unit; single darts are supported since WU30b, a full score since WU31.
  const intent = await input(gameId, { type: 'INTENT_CONFIRMATION', inputId: 'input-1', intent: 'SETUP' });
  assert.deepEqual([intent.body.status, intent.body.error?.code], ['REJECTED', 'UNSUPPORTED_CAPABILITY']);
});

test('BE-29 the first manual turn makes the match per dart, and a total is refused after it', async () => {
  const gameId = await match();
  assert.equal((await input(gameId, turn('T20', 'T20', 'T20'))).body.status, 'ACCEPTED');
  const scored = await remaining(gameId);
  const total = await input(gameId, TOTAL_60);
  assert.deepEqual([total.body.status, total.body.error?.code], ['REJECTED', 'INVALID_GAME_INPUT']);
  assert.match(total.body.error.message, /entry ?mode|per (dart|visit)|manualPerDart/i);
  assert.deepEqual(await remaining(gameId), scored);
});
