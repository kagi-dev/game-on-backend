import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before } from 'node:test';
import pg from 'pg';
import { buildServer as buildAccess } from '../../src/access/server.ts';
import { sqsSend } from '../../src/gameplay/dispatch.ts';
import { rebuildFromExport, type LogExport } from '../../src/gameplay/engine.ts';
import { inputHandler } from '../../src/gameplay/inputs.ts';
import { lifecycleHandler } from '../../src/gameplay/lifecycle.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { buildServer as buildGameplay } from '../../src/gameplay/server.ts';
import { startWorker, type Handler } from '../../src/gameplay/worker.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl, serviceEnv } from './local-env.ts';
import { testQueue } from './queue.ts';

export type Answer = { status: number; body: Record<string, any> };
export type Configuration = { startScore: number; inRule: string; outRule: string; match: { format: string; legsToWin: number } };

// A test file can add or wrap handlers (with Gameplay's database), give its queue another visibility timeout and
// give generated commands another processing deadline.
export type Options = { visibilitySeconds?: number; deadlineMs?: number; handlers?: (handlers: Record<string, Handler>, db: pg.Pool) => Record<string, Handler> };

// A whole playing field for one test file: Gameplay with its worker, Client access with a user of its own, a queue
// of its own; a manual match is played through /api/v1 and every answer is checked against the contract.
export async function playground(name: string, options: Options = {}) {
  const gameplayDb = new pg.Pool({ connectionString: roleUrl('gameplay') });
  const accessDb = new pg.Pool({ connectionString: roleUrl('access') });
  const queue = await testQueue(name, options.visibilitySeconds);
  const toQueue = sqsSend(queue.sqs, queue.queueUrl);
  const gameplay = buildGameplay(loadConfig(serviceEnv('gameplay')), { db: gameplayDb, send: toQueue });
  const gameplayUrl = await gameplay.listen({ host: '127.0.0.1', port: 0 });
  const base: Record<string, Handler> = { SESSION_COMMAND: lifecycleHandler(systemPorts), INPUT: inputHandler(systemPorts) };
  const handlers = options.handlers ? options.handlers(base, gameplayDb) : base;
  const worker = startWorker({ db: gameplayDb, sqs: queue.sqs, queueUrl: queue.queueUrl, waitSeconds: 1, handlers, send: toQueue, deadlineMs: options.deadlineMs });
  const token = `token-${randomUUID().slice(0, 8)}`;
  // The playground's user, and another user with a token of its own.
  const env = { ...serviceEnv('access'), GAMEPLAY_INTERNAL_URL: gameplayUrl, IDENTITY_MODE: 'dev', DEV_TOKENS: `${token}:player-${token},other-${token}:other-${token}` };
  const app = buildAccess(loadConfig(env), { db: accessDb });
  const auth = { authorization: `Bearer ${token}` };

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

  const view = async (gameId: string) => (await app.inject({ method: 'GET', url: `/api/v1/sessions/${gameId}`, headers: auth })).json();

  const OPERATIONS = { commands: 'submitSessionCommand', inputs: 'submitInput', corrections: 'correctInput' };
  async function send(gameId: string, path: keyof typeof OPERATIONS, body: Record<string, unknown>): Promise<Answer> {
    const sent = await app.inject({ method: 'POST', url: `/api/v1/sessions/${gameId}/${path}`, headers: auth, payload: body });
    let answer: Answer = { status: sent.statusCode, body: sent.json() };
    assert.deepEqual(validateResponse(OPERATIONS[path], answer.status, answer.body), { ok: true }, JSON.stringify(answer));
    const status = () => app.inject({ method: 'GET', url: `/api/v1/sessions/${gameId}/commands/${body.commandId}`, headers: auth });
    for (const until = Date.now() + 8000; answer.status === 202 && Date.now() < until; await sleep(100)) {
      const polled = await status();
      answer = { status: polled.json().status === 'PENDING' ? 202 : polled.statusCode, body: polled.json() };
    }
    // Every outcome, also as getCommandStatus gives it back, is checked against the contract and is the same outcome.
    if (answer.status === 200) {
      const read = await status();
      assert.deepEqual([read.statusCode, validateResponse('getCommandStatus', 200, read.json())], [200, { ok: true }], read.body);
      assert.deepEqual(read.json(), answer.body);
    }
    return answer;
  }

  // A started manual match of a SELF and a GUEST, or a DARTBOT of the level given; the SELF throws first unless the bot starts.
  async function match(configuration: Configuration = { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } }, opponent: { bot?: number; botStarts?: boolean } = {}) {
    const other = opponent.bot ? { type: 'DARTBOT', level: opponent.bot } : { type: 'GUEST', name: 'Ann' };
    const setup = { game: 'X01', configuration, participantMode: 'INDIVIDUAL', inputMethod: 'MANUAL', competitors: [{ members: [{ type: 'SELF' }] }, { members: [other] }] };
    const created = await app.inject({ method: 'POST', url: '/api/v1/sessions', headers: { ...auth, 'idempotency-key': `key-${randomUUID()}` }, payload: setup });
    const session = created.json();
    const first = session.competitors[opponent.botStarts ? 1 : 0];
    const lifecycle = async (command: Record<string, unknown>) => send(session.id, 'commands', { commandId: `cmd-${randomUUID()}`, baseRevision: (await view(session.id)).revision, ...command });
    assert.equal((await lifecycle({ action: 'SET_FIRST_THROWER', competitorId: first.id, throwerId: first.members[0].id })).body.status, 'ACCEPTED');
    assert.equal((await lifecycle({ action: 'START' })).body.status, 'ACCEPTED');
    return session.id as string;
  }

  // An input in the current context, or in the context given.
  async function input(gameId: string, given: object, context?: object) {
    const now = await view(gameId);
    return send(gameId, 'inputs', { commandId: `cmd-${randomUUID()}`, baseRevision: now.revision, context: context ?? now.currentTurn.context, input: given });
  }
  // A correction of an accepted input, at the current revision unless another is given.
  async function correct(gameId: string, inputId: string, replacement: object | null, baseRevision?: number) {
    const revision = baseRevision ?? (await view(gameId)).revision;
    return send(gameId, 'corrections', { commandId: `cmd-${randomUUID()}`, baseRevision: revision, inputId, replacement });
  }
  const inputsOf = async (gameId: string) => Number((await gameplayDb.query('SELECT count(*) FROM gameplay.inputs WHERE game_id = $1', [gameId])).rows[0].count);
  // The stored engine session, rebuilt, to read what the engine recorded (a bust, for example).
  async function engineOf(gameId: string) {
    const record = (await gameplayDb.query('SELECT engine_record FROM gameplay.sessions WHERE game_id = $1', [gameId])).rows[0].engine_record as LogExport;
    const rebuilt = rebuildFromExport(record);
    assert.ok(rebuilt.ok, JSON.stringify(rebuilt));
    return rebuilt.session;
  }

  // The session once the game has no pending command left (a generated bot visit included), at most 8 seconds.
  async function idle(gameId: string) {
    const pending = async () => Number((await gameplayDb.query(`SELECT count(*) FROM gameplay.commands WHERE game_id = $1 AND status = 'PENDING'`, [gameId])).rows[0].count);
    for (const until = Date.now() + 8000; (await pending()) > 0 && Date.now() < until; await sleep(100));
    return view(gameId);
  }

  // A request to /api/v1 as the playground's user, answered as it comes.
  const request = (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers: auth, ...(payload ? { payload } : {}) });

  const otherAuth = { authorization: `Bearer other-${token}` };
  return { view, match, input, correct, inputsOf, engineOf, idle, request, db: gameplayDb, send: toQueue, access: app, accessEnv: env, accessDb, auth, otherAuth };
}

export const turn = (...beds: string[]) => ({ type: 'MANUAL_TURN', darts: beds.map((bed) => ({ type: 'BOARD_HIT', bed })) });
export const total = (score: number, outcome = 'NORMAL', extra: Record<string, unknown> = {}) => ({ type: 'VISIT_SCORE', total: score, dartsThrown: 3, outcome, checkoutAttempts: 0, ...extra });
