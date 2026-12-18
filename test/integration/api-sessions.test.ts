import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { parse } from 'yaml';
import { buildServer as buildAccess } from '../../src/access/server.ts';
import { sqsSend } from '../../src/gameplay/dispatch.ts';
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
const queue = await testQueue('api-sessions');

// Gameplay on a free port with its worker, counting the requests that reach it.
const gameplay = buildGameplay(loadConfig(serviceEnv('gameplay')), { db: gameplayDb, send: sqsSend(queue.sqs, queue.queueUrl) });
let gameplayCalls = 0;
gameplay.addHook('onRequest', async () => void gameplayCalls++);
const gameplayUrl = await gameplay.listen({ host: '127.0.0.1', port: 0 });
const worker = startWorker({ db: gameplayDb, sqs: queue.sqs, queueUrl: queue.queueUrl, waitSeconds: 1, handlers: { SESSION_COMMAND: lifecycleHandler(systemPorts) } });

// Users of their own for this file, so the lists hold only what the tests made.
const run = randomUUID().slice(0, 8);
const [A, B, C] = ['a', 'b', 'c'].map((name) => ({ token: `token-${name}-${run}`, user: `user-${name}-${run}` }));
const DEV_TOKENS = [A, B, C].map(({ token, user }) => `${token}:${user}`).join(',');
const access = (db = accessDb) =>
  buildAccess(loadConfig({ ...serviceEnv('access'), GAMEPLAY_INTERNAL_URL: gameplayUrl, IDENTITY_MODE: 'dev', DEV_TOKENS }), { db });
const app = access();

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

const contract = parse(readFileSync(new URL('../../api/v1/openapi.yaml', import.meta.url), 'utf8'));
const X01_EXAMPLE = contract.paths['/sessions'].post.requestBody.content['application/json'].examples.X01.value;
const as = (who: { token: string }) => ({ authorization: `Bearer ${who.token}` });

async function create(who = A, setup: object = X01_EXAMPLE, key = `key-${randomUUID()}`) {
  const answer = await app.inject({ method: 'POST', url: '/api/v1/sessions', headers: { ...as(who), 'idempotency-key': key }, payload: setup });
  return { key, status: answer.statusCode, body: answer.json() };
}
const get = (url: string, who: { token: string } | null = A) => app.inject({ method: 'GET', url, headers: who ? as(who) : {} });

// A session command through /api/v1, then getCommandStatus until it has an outcome.
async function command(gameId: string, body: Record<string, unknown>, who = A) {
  const baseRevision = (await get(`/api/v1/sessions/${gameId}`, who)).json().revision ?? 0;
  const commandId = `cmd-${randomUUID()}`;
  const sent = await app.inject({ method: 'POST', url: `/api/v1/sessions/${gameId}/commands`, headers: as(who), payload: { commandId, baseRevision, ...body } });
  let answer = { status: sent.statusCode, body: sent.json() };
  assert.deepEqual(validateResponse('submitSessionCommand', answer.status, answer.body), { ok: true }, JSON.stringify(answer));
  for (const until = Date.now() + 8000; answer.status === 202 && Date.now() < until; await sleep(100)) {
    const status = await get(`/api/v1/sessions/${gameId}/commands/${commandId}`, who);
    answer = { status: status.json().status === 'PENDING' ? 202 : status.statusCode, body: status.json() };
  }
  return { commandId, ...answer };
}

test("BE-11 getSession and listSessions answer the user's own session", async () => {
  const created = await create();
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const read = await get(`/api/v1/sessions/${created.body.id}`);
  assert.deepEqual([read.statusCode, read.json().id], [200, created.body.id]);
  assert.deepEqual(validateResponse('getSession', 200, read.json()), { ok: true });
  const list = await get('/api/v1/sessions');
  assert.equal(list.statusCode, 200, list.body);
  assert.deepEqual(validateResponse('listSessions', 200, list.json()), { ok: true });
  assert.ok(list.json().items.some((item: { id: string }) => item.id === created.body.id));
});

test("BE-13 another user's session does not exist for the caller", async () => {
  const created = await create();
  const own = await command(created.body.id, { action: 'SET_READY', competitorId: created.body.competitors[0].id, ready: true });
  assert.equal(own.status, 200);
  const notFound = async (answer: { statusCode: number; json(): { code: string } }, operationId: string) => {
    assert.deepEqual([answer.statusCode, answer.json().code], [404, 'NOT_FOUND'], operationId);
    assert.deepEqual(validateResponse(operationId, 404, answer.json()), { ok: true });
  };
  await notFound(await get(`/api/v1/sessions/${created.body.id}`, B), 'getSession');
  await notFound(await app.inject({ method: 'POST', url: `/api/v1/sessions/${created.body.id}/commands`, headers: as(B), payload: { commandId: `cmd-${randomUUID()}`, baseRevision: 1, action: 'ABORT' } }), 'submitSessionCommand');
  await notFound(await get(`/api/v1/sessions/${created.body.id}/commands/${own.commandId}`, B), 'getCommandStatus');
  assert.ok(!(await get('/api/v1/sessions', B)).json().items.some((item: { id: string }) => item.id === created.body.id));
  assert.equal((await get(`/api/v1/sessions/${created.body.id}`)).json().status, 'PREPARING', 'the session itself is unchanged');
});

test('BE-33 a session is made ready and started through /api/v1', async () => {
  // Under autoscoring no first thrower is needed, so SET_READY and START are the whole preparation.
  const created = await create(A, { ...X01_EXAMPLE, inputMethod: 'AUTOSCORING' });
  const competitorId = created.body.competitors[0].id;
  const ready = await command(created.body.id, { action: 'SET_READY', competitorId, ready: true });
  assert.deepEqual([ready.status, ready.body.status], [200, 'ACCEPTED'], JSON.stringify(ready.body));
  const started = await command(created.body.id, { action: 'START' });
  assert.deepEqual([started.status, started.body.status], [200, 'ACCEPTED'], JSON.stringify(started.body));
  const read = await get(`/api/v1/sessions/${created.body.id}`);
  assert.equal(read.json().status, 'ACTIVE');
  assert.deepEqual(validateResponse('getSession', 200, read.json()), { ok: true });
});

test('BE-11 listSessions filters on status and pages with a cursor', async () => {
  const preparing = await create(C);
  const active = await create(C, { ...X01_EXAMPLE, inputMethod: 'AUTOSCORING' });
  assert.equal((await command(active.body.id, { action: 'START' }, C)).body.status, 'ACCEPTED');

  const onlyActive = (await get('/api/v1/sessions?status=ACTIVE', C)).json();
  assert.deepEqual(onlyActive.items.map((item: { id: string }) => item.id), [active.body.id]);
  assert.deepEqual(validateResponse('listSessions', 200, onlyActive), { ok: true });

  const first = (await get('/api/v1/sessions?limit=1', C)).json();
  assert.equal(first.items.length, 1);
  assert.equal(typeof first.nextCursor, 'string');
  const second = (await get(`/api/v1/sessions?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`, C)).json();
  assert.deepEqual(validateResponse('listSessions', 200, second), { ok: true });
  assert.deepEqual([...first.items, ...second.items].map((item: { id: string }) => item.id).sort(), [preparing.body.id, active.body.id].sort());
  assert.equal(second.nextCursor, null);
});

test('BE-02 the session operations refuse a missing token, an invalid body and an unknown command as the contract says', async () => {
  const created = await create();
  const before = gameplayCalls;
  const unauthenticated = await get(`/api/v1/sessions/${created.body.id}`, null);
  assert.deepEqual([unauthenticated.statusCode, unauthenticated.json().code], [401, 'UNAUTHENTICATED']);
  assert.deepEqual(validateResponse('getSession', 401, unauthenticated.json()), { ok: true });
  const invalid = await app.inject({ method: 'POST', url: `/api/v1/sessions/${created.body.id}/commands`, headers: as(A), payload: { commandId: 'cmd-1', baseRevision: 0, action: 'JUMP' } });
  assert.deepEqual([invalid.statusCode, invalid.json().code], [400, 'INVALID_REQUEST']);
  assert.deepEqual(validateResponse('submitSessionCommand', 400, invalid.json()), { ok: true });
  assert.equal(gameplayCalls, before, 'Gameplay is not reached for 401 and 400');
  const unknown = await get(`/api/v1/sessions/${created.body.id}/commands/cmd-${randomUUID()}`);
  assert.deepEqual([unknown.statusCode, unknown.json().code], [404, 'COMMAND_UNKNOWN']);
  assert.deepEqual(validateResponse('getCommandStatus', 404, unknown.json()), { ok: true });
});

test('BE-02 a failing Client access database answers 503 DEPENDENCY_UNAVAILABLE', async (t) => {
  // Nothing listens on port 1: every query of Client access's own database fails.
  const broken = new pg.Pool({ connectionString: 'postgres://gameon_access:none@127.0.0.1:1/gameon', connectionTimeoutMillis: 1000 });
  const cut = access(broken);
  t.after(async () => {
    await cut.close();
    await broken.end();
  });
  const created = await cut.inject({ method: 'POST', url: '/api/v1/sessions', headers: { ...as(A), 'idempotency-key': `key-${randomUUID()}` }, payload: X01_EXAMPLE });
  const resolved = await cut.inject({ method: 'GET', url: `/api/v1/session-creations/key-${randomUUID()}`, headers: as(A) });
  for (const [answer, operationId] of [[created, 'createSession'], [resolved, 'resolveSessionCreation']] as const) {
    assert.deepEqual([answer.statusCode, answer.json().code, answer.json().retryable], [503, 'DEPENDENCY_UNAVAILABLE', true], operationId);
    assert.deepEqual(validateResponse(operationId, 503, answer.json()), { ok: true });
  }
});

test('BE-07 a creation Gameplay refused resolves as CREATION_UNKNOWN', async () => {
  const remote = await create(A, { ...X01_EXAMPLE, competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'REMOTE', participantRef: 'friend-1' }] }] });
  assert.deepEqual([remote.status, remote.body.code], [400, 'UNSUPPORTED_CAPABILITY']);
  const resolved = await get(`/api/v1/session-creations/${remote.key}`);
  assert.deepEqual([resolved.statusCode, resolved.json().code], [404, 'CREATION_UNKNOWN']);
  assert.deepEqual(validateResponse('resolveSessionCreation', 404, resolved.json()), { ok: true });
});

test('BE-11 competitor names until the nickname exists [proposal]', async () => {
  // The app's own name for the SELF competitor is not used: the backend names it.
  const setup = {
    ...X01_EXAMPLE,
    competitors: [{ name: 'Captain', members: [{ type: 'SELF' }] }, { members: [{ type: 'GUEST', name: 'Sam' }] }, { members: [{ type: 'DARTBOT', level: 10 }] }],
  };
  const created = await create(C, setup);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const list = (await get('/api/v1/sessions', C)).json();
  assert.deepEqual(validateResponse('listSessions', 200, list), { ok: true });
  const item = list.items.find((summary: { id: string }) => summary.id === created.body.id);
  assert.deepEqual(item?.competitorNames, ['You', 'Sam', 'Dartbot lvl 10']);
});
