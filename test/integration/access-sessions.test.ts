import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { parse } from 'yaml';
import { buildServer as buildAccess } from '../../src/access/server.ts';
import { buildServer as buildGameplay } from '../../src/gameplay/server.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl, serviceEnv } from './local-env.ts';

const gameplayDb = new pg.Pool({ connectionString: roleUrl('gameplay') });
const accessDb = new pg.Pool({ connectionString: roleUrl('access') });
const TOKENS = 'token-a:user-a,token-b:user-b';
const as = (token: string) => ({ authorization: `Bearer ${token}` });

// Gameplay on a free port, counting the requests that reach it.
const gameplay = buildGameplay(loadConfig(serviceEnv('gameplay')), { db: gameplayDb, send: async () => {} });
let gameplayCalls = 0;
gameplay.addHook('onRequest', async () => void gameplayCalls++);
const gameplayUrl = await gameplay.listen({ host: '127.0.0.1', port: 0 });

// Client access with its own values and pool, routed to the given Gameplay.
const access = (url = gameplayUrl) =>
  buildAccess(loadConfig({ ...serviceEnv('access'), GAMEPLAY_INTERNAL_URL: url, IDENTITY_MODE: 'dev', DEV_TOKENS: TOKENS }), { db: accessDb });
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
  await gameplay.close();
  await Promise.all([gameplayDb.end(), accessDb.end()]);
});

const contract = parse(readFileSync(new URL('../../api/v1/openapi.yaml', import.meta.url), 'utf8'));
const X01_EXAMPLE = contract.paths['/sessions'].post.requestBody.content['application/json'].examples.X01.value;

async function create(server: typeof app, body: unknown, key: string | null = `key-${randomUUID()}`, token: string | null = 'token-a') {
  const headers = { ...(token ? as(token) : {}), ...(key ? { 'idempotency-key': key } : {}) };
  const answer = await server.inject({ method: 'POST', url: '/api/v1/sessions', headers, payload: body as object });
  return { key, status: answer.statusCode, body: answer.json() };
}
const resolve = (server: typeof app, key: string, token = 'token-a') => server.inject({ method: 'GET', url: `/api/v1/session-creations/${key}`, headers: as(token) });
const sessionsOf = async (gameId: string) => Number((await gameplayDb.query('SELECT count(*) FROM gameplay.sessions WHERE game_id = $1', [gameId])).rows[0].count);

test('BE-07 createSession answers 201 with a session in preparation, valid against the contract', async () => {
  const created = await create(app, X01_EXAMPLE);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(validateResponse('createSession', 201, created.body), { ok: true });
  assert.deepEqual([created.body.status, created.body.phase, created.body.revision], ['PREPARING', 'PREPARATION', 0]);
  assert.equal(await sessionsOf(created.body.id), 1);
});

test('BE-07 a retry with the same key returns the same session, another body is a conflict, another user is separate', async () => {
  const first = await create(app, X01_EXAMPLE);
  const again = await create(app, X01_EXAMPLE, first.key);
  assert.deepEqual([again.status, again.body], [201, first.body]);
  assert.equal(await sessionsOf(first.body.id), 1);

  const other = await create(app, { ...X01_EXAMPLE, configuration: { ...X01_EXAMPLE.configuration, startScore: 301 } }, first.key);
  assert.deepEqual([other.status, other.body.code], [409, 'IDENTITY_CONFLICT']);
  assert.deepEqual(validateResponse('createSession', 409, other.body), { ok: true });

  const otherUser = await create(app, X01_EXAMPLE, first.key, 'token-b');
  assert.equal(otherUser.status, 201);
  assert.notEqual(otherUser.body.id, first.body.id);
});

test('BE-07 after Gameplay was unreachable a retry creates the same session and resolveSessionCreation finds it', async (t) => {
  const cut = access('http://127.0.0.1:1');
  t.after(() => cut.close());
  const key = `key-${randomUUID()}`;
  const failed = await create(cut, X01_EXAMPLE, key);
  assert.deepEqual([failed.status, failed.body.code, failed.body.retryable], [503, 'DEPENDENCY_UNAVAILABLE', true]);
  assert.deepEqual(validateResponse('createSession', 503, failed.body), { ok: true });

  const retried = await create(app, X01_EXAMPLE, key);
  assert.equal(retried.status, 201);
  const resolved = await resolve(app, key);
  assert.deepEqual([resolved.statusCode, resolved.json()], [200, retried.body]);
  assert.deepEqual(validateResponse('resolveSessionCreation', 200, resolved.json()), { ok: true });
  // The game id was fixed at the first request, so the retry made the same and only game.
  const recorded = (await accessDb.query('SELECT game_id FROM access.creations WHERE user_id = $1 AND creation_key = $2', ['user-a', key])).rows;
  assert.deepEqual(recorded, [{ game_id: retried.body.id }]);
});

test("BE-07 resolveSessionCreation answers CREATION_UNKNOWN for an unknown key or another user's key", async () => {
  const created = await create(app, X01_EXAMPLE);
  assert.equal((await resolve(app, created.key!)).statusCode, 200);
  for (const answer of [await resolve(app, `key-${randomUUID()}`), await resolve(app, created.key!, 'token-b')]) {
    assert.deepEqual([answer.statusCode, answer.json().code], [404, 'CREATION_UNKNOWN']);
    assert.deepEqual(validateResponse('resolveSessionCreation', 404, answer.json()), { ok: true });
  }
});

test('BE-02 createSession refuses a missing token, a missing key, an invalid body and an unsupported setup as the contract says', async () => {
  const before = gameplayCalls;
  const refused = [
    [await create(app, X01_EXAMPLE, undefined, null), 401, 'UNAUTHENTICATED'],
    [await create(app, X01_EXAMPLE, null), 400, 'INVALID_REQUEST'],
    [await create(app, { ...X01_EXAMPLE, competitors: [] }), 400, 'INVALID_REQUEST'],
  ] as const;
  for (const [answer, status, code] of refused) {
    assert.deepEqual([answer.status, answer.body.code], [status, code], JSON.stringify(answer.body));
    assert.deepEqual(validateResponse('createSession', status, answer.body), { ok: true });
  }
  // A body that cannot be read as JSON, or is not JSON at all, is a body outside the contract too.
  for (const [payload, type] of [['{', 'application/json'], ['', 'application/json'], ['game=X01', 'text/plain']]) {
    const raw = await app.inject({ method: 'POST', url: '/api/v1/sessions', headers: { ...as('token-a'), 'idempotency-key': `key-${randomUUID()}`, 'content-type': type }, payload });
    assert.deepEqual([raw.statusCode, raw.json().code], [400, 'INVALID_REQUEST'], `${type} ${JSON.stringify(payload)}: ${raw.body}`);
    assert.deepEqual(validateResponse('createSession', 400, raw.json()), { ok: true });
  }
  assert.equal(gameplayCalls, before, 'Gameplay is not called for 401 and 400 INVALID_REQUEST');

  const remote = await create(app, { ...X01_EXAMPLE, competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'REMOTE', participantRef: 'friend-1' }] }] });
  assert.deepEqual([remote.status, remote.body.code], [400, 'UNSUPPORTED_CAPABILITY']);
  assert.deepEqual(validateResponse('createSession', 400, remote.body), { ok: true });
});
