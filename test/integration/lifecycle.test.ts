import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { sqsSend } from '../../src/gameplay/dispatch.ts';
import { rebuildFromExport, type LogExport } from '../../src/gameplay/engine.ts';
import { lifecycleHandler } from '../../src/gameplay/lifecycle.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { buildServer } from '../../src/gameplay/server.ts';
import { startWorker } from '../../src/gameplay/worker.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl, serviceEnv } from './local-env.ts';
import { testQueue } from './queue.ts';

const db = new pg.Pool({ connectionString: roleUrl('gameplay') });
const queue = await testQueue('lifecycle');
const app = buildServer(loadConfig(serviceEnv('gameplay')), { db, send: sqsSend(queue.sqs, queue.queueUrl) });
const worker = startWorker({ db, sqs: queue.sqs, queueUrl: queue.queueUrl, waitSeconds: 1, handlers: { SESSION_COMMAND: lifecycleHandler(systemPorts) } });

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  const client = await db.connect();
  await migrate(client, 'gameplay').finally(() => client.release());
});
after(async () => {
  await worker.stop();
  await app.close();
  await queue.remove();
  await db.end();
});

type Competitor = { id: string; ready: boolean; members: { id: string; type: string }[] };
const X01 = { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 3 } };
const members = (...list: object[]) => list.map((member) => ({ members: [member] }));
const SELF = { type: 'SELF' };
const BOT = { type: 'DARTBOT', level: 5 };
const guest = (name: string) => ({ type: 'GUEST', name });

async function create(competitors: object[], inputMethod = 'MANUAL') {
  const gameId = `wu29-${randomUUID()}`;
  const setup = { game: 'X01', configuration: X01, participantMode: 'INDIVIDUAL', inputMethod, competitors };
  const answer = await app.inject({ method: 'POST', url: '/internal/sessions', payload: { gameId, ownerUserId: 'user-1', setup } });
  assert.equal(answer.statusCode, 201, answer.body);
  return gameId;
}
const view = async (gameId: string) => (await app.inject({ method: 'GET', url: `/internal/sessions/${gameId}` })).json();
const stored = async (gameId: string) => (await db.query('SELECT status, engine_record FROM gameplay.sessions WHERE game_id = $1', [gameId])).rows[0];

// Sends one session command through the internal admission and waits for its outcome, which must be a TerminalCommand.
async function act(gameId: string, command: Record<string, unknown>) {
  const baseRevision = (await view(gameId)).revision;
  const commandId = `cmd-${randomUUID()}`;
  const payload = { commandId, baseRevision, ...command };
  let status = (await app.inject({ method: 'POST', url: `/internal/sessions/${gameId}/commands`, payload: { commandId, kind: 'SESSION_COMMAND', payload, baseRevision, context: {} } })).json();
  for (const until = Date.now() + 8000; status.status === 'PENDING' && Date.now() < until; await sleep(50)) {
    status = (await app.inject({ method: 'GET', url: `/internal/sessions/${gameId}/commands/${commandId}` })).json();
  }
  assert.deepEqual(validateResponse('submitInput', 200, status), { ok: true }, JSON.stringify(status));
  return status as { status: string; revision?: number; error?: { code: string } };
}
const rejected = (outcome: { status: string; error?: { code: string } }) => [outcome.status, outcome.error?.code];

const accepted = (outcome: { status: string; revision?: number }) => [outcome.status, outcome.revision];
const ids = async (gameId: string) => (await view(gameId)).competitors.map((competitor: Competitor) => competitor.id);

test('BE-33 participants, readiness and play order change in preparation, and every competitor is ready from creation', async () => {
  const gameId = await create(members(SELF, guest('Ann')));
  assert.deepEqual((await view(gameId)).competitors.map((competitor: Competitor) => competitor.ready), [true, true]);

  assert.deepEqual(accepted(await act(gameId, { action: 'ADD_PARTICIPANT', competitor: { members: [guest('Bo')] } })), ['ACCEPTED', 1]);
  const added = (await view(gameId)).competitors[2] as Competitor & { members: { name: string }[] };
  assert.deepEqual([typeof added.id, typeof added.members[0]!.id, added.members[0]!.name, added.ready], ['string', 'string', 'Bo', true]);

  const order = (await ids(gameId)).reverse();
  assert.deepEqual(accepted(await act(gameId, { action: 'SET_PLAY_ORDER', competitorIds: order })), ['ACCEPTED', 2]);
  assert.deepEqual(await ids(gameId), order);

  assert.deepEqual(accepted(await act(gameId, { action: 'SET_READY', competitorId: order[0], ready: false })), ['ACCEPTED', 3]);
  assert.deepEqual((await view(gameId)).competitors.map((competitor: Competitor) => competitor.ready), [false, true, true]);

  assert.deepEqual(accepted(await act(gameId, { action: 'REMOVE_PARTICIPANT', competitorId: added.id })), ['ACCEPTED', 4]);
  assert.deepEqual(await ids(gameId), order.filter((id: string) => id !== added.id));
});

test('BE-33 a preparation action outside the supported scope or with an incomplete order is rejected and changes nothing', async () => {
  const full = await create(members(SELF, guest('Ann'), guest('Bo'), BOT));
  const withBot = await create(members(SELF, BOT));
  const single = await create(members(SELF));
  const cases: [string, Record<string, unknown>, string][] = [
    [full, { action: 'ADD_PARTICIPANT', competitor: { members: [guest('Cy')] } }, 'UNSUPPORTED_CAPABILITY'],
    [withBot, { action: 'ADD_PARTICIPANT', competitor: { members: [{ type: 'DARTBOT', level: 3 }] } }, 'UNSUPPORTED_CAPABILITY'],
    [withBot, { action: 'ADD_PARTICIPANT', competitor: { members: [{ type: 'REMOTE', participantRef: 'friend-1' }] } }, 'UNSUPPORTED_CAPABILITY'],
    [withBot, { action: 'SET_PLAY_ORDER', competitorIds: (await ids(withBot)).slice(0, 1) }, 'INVALID_REQUEST'],
    [single, { action: 'REMOVE_PARTICIPANT', competitorId: (await ids(single))[0] }, 'INVALID_REQUEST'],
    [withBot, { action: 'SET_READY', competitorId: 'no-such-competitor', ready: false }, 'INVALID_REQUEST'],
    // CONFIGURE through the admission and the worker: a REJECTED outcome, valid against TerminalCommand (checked in act).
    [withBot, { action: 'CONFIGURE', game: 'X01', configuration: { ...X01, startScore: 301 } }, 'UNSUPPORTED_CAPABILITY'],
  ];
  for (const [gameId, command, code] of cases) {
    const before = await view(gameId);
    assert.deepEqual(rejected(await act(gameId, command)), ['REJECTED', code], JSON.stringify(command));
    const { updatedAt: _a, ...was } = before;
    const { updatedAt: _b, ...is } = await view(gameId);
    assert.deepEqual(is, was, `${command.action} changed nothing`);
  }
});

test('BE-33 START needs every competitor ready and, under manual input, a first thrower, and makes the engine session with the play order and that starter', async () => {
  // A first thrower is set, so only the readiness can stop this START.
  const notReady = await create(members(SELF, BOT));
  const [ready] = (await view(notReady)).competitors as Competitor[];
  assert.equal((await act(notReady, { action: 'SET_FIRST_THROWER', competitorId: ready!.id, throwerId: ready!.members[0]!.id })).status, 'ACCEPTED');
  assert.equal((await act(notReady, { action: 'SET_READY', competitorId: ready!.id, ready: false })).status, 'ACCEPTED');
  assert.deepEqual(rejected(await act(notReady, { action: 'START' })), ['REJECTED', 'MISSING_INFORMATION']);
  assert.equal((await stored(notReady)).status, 'PREPARING');

  const gameId = await create(members(SELF, BOT));
  assert.deepEqual((await view(gameId)).requiredInformation, [{ code: 'STARTING_THROWER', inputIds: [], blocking: true }]);
  assert.deepEqual(rejected(await act(gameId, { action: 'START' })), ['REJECTED', 'MISSING_INFORMATION']);

  const [self, bot] = (await view(gameId)).competitors as Competitor[];
  assert.equal((await act(gameId, { action: 'SET_PLAY_ORDER', competitorIds: [bot!.id, self!.id] })).status, 'ACCEPTED');
  // The first thrower is not the first in the play order, so the starter can only come from SET_FIRST_THROWER.
  assert.equal((await act(gameId, { action: 'SET_FIRST_THROWER', competitorId: self!.id, throwerId: self!.members[0]!.id })).status, 'ACCEPTED');
  assert.deepEqual((await view(gameId)).requiredInformation, []);
  assert.equal((await act(gameId, { action: 'START' })).status, 'ACCEPTED');

  const row = await stored(gameId);
  assert.equal(row.status, 'ACTIVE');
  const engine = rebuildFromExport(row.engine_record as LogExport);
  assert.ok(engine.ok, JSON.stringify(engine));
  assert.deepEqual(engine.session.header.competitors.map((competitor) => competitor.id), [bot!.id, self!.id]);
  assert.equal(engine.session.header.starter, self!.id);
});

test('BE-33 after START preparation is closed, and ABORT and LEAVE end the session', async () => {
  const gameId = await create(members(SELF, guest('Ann')));
  const [self] = (await view(gameId)).competitors as Competitor[];
  await act(gameId, { action: 'SET_FIRST_THROWER', competitorId: self!.id, throwerId: self!.members[0]!.id });
  assert.equal((await act(gameId, { action: 'START' })).status, 'ACCEPTED');

  assert.deepEqual(rejected(await act(gameId, { action: 'ADD_PARTICIPANT', competitor: { members: [guest('Bo')] } })), ['REJECTED', 'INVALID_GAME_INPUT']);
  assert.equal((await act(gameId, { action: 'ABORT' })).status, 'ACCEPTED');
  const row = await stored(gameId);
  assert.equal(row.status, 'TERMINATED');
  const engine = rebuildFromExport(row.engine_record as LogExport);
  assert.equal(engine.ok && engine.session.state.status, 'discarded');
  assert.deepEqual(rejected(await act(gameId, { action: 'ABORT' })), ['REJECTED', 'INVALID_GAME_INPUT']);

  const leaving = await create(members(SELF));
  assert.equal((await act(leaving, { action: 'LEAVE' })).status, 'ACCEPTED');
  assert.equal((await stored(leaving)).status, 'TERMINATED');
});
