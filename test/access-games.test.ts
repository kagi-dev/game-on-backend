import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import Fastify from 'fastify';
import pg from 'pg';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildServer as buildAccess } from '../src/access/server.ts';
import { getGameDefinition } from '../src/gameplay/catalogue.ts';
import { buildServer as buildGameplay } from '../src/gameplay/server.ts';
import { loadConfig } from '../src/shared/config.ts';
import { validateResponse } from '../src/shared/contract.ts';

// Neither process touches the database or the queue for these operations, so these addresses are never contacted.
const ENV = {
  DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  AWS_REGION: 'eu-central-1',
  GAMEPLAY_QUEUE_URL: 'http://127.0.0.1:1/queue/none.fifo',
  OBJECTS_BUCKET: 'none',
  IDENTITY_MODE: 'dev',
  DEV_TOKENS: 'token-a:user-a,token-b:user-b',
};
const VALID = { authorization: 'Bearer token-a' };

// Gameplay on a free port, counting the requests that reach it, and Client access routed to it.
async function processes(t: TestContext, gameplayUrl?: string) {
  const gameplay = buildGameplay(loadConfig(ENV), { db: new pg.Pool({ connectionString: ENV.DATABASE_URL }), send: async () => {} });
  let calls = 0;
  gameplay.addHook('onRequest', async () => void calls++);
  const address = await gameplay.listen({ host: '127.0.0.1', port: 0 });
  const access = buildAccess(loadConfig({ ...ENV, GAMEPLAY_INTERNAL_URL: gameplayUrl ?? address }), { db: new pg.Pool({ connectionString: ENV.DATABASE_URL }) });
  t.after(async () => {
    await access.close();
    await gameplay.close();
  });
  return { access, calls: () => calls };
}

test('BE-06 listGames on api/v1 answers the X01 definition, valid against the contract', async (t) => {
  const { access } = await processes(t);
  const answer = await access.inject({ method: 'GET', url: '/api/v1/games', headers: VALID });
  assert.equal(answer.statusCode, 200);
  assert.deepEqual(answer.json().map((game: { code: string }) => game.code), ['X01']);
  assert.deepEqual(validateResponse('listGames', 200, answer.json()), { ok: true });
});

test('BE-06 getGameDefinition answers X01, 404 NOT_FOUND for another game and 400 INVALID_REQUEST for an unknown code', async (t) => {
  const { access } = await processes(t);
  const cases: [string, number, string | null][] = [['X01', 200, null], ['CRICKET', 404, 'NOT_FOUND'], ['DARTS', 400, 'INVALID_REQUEST']];
  for (const [code, status, error] of cases) {
    const answer = await access.inject({ method: 'GET', url: `/api/v1/games/${code}`, headers: VALID });
    assert.equal(answer.statusCode, status, code);
    if (error) assert.equal(answer.json().code, error, code);
    else assert.deepEqual(answer.json(), getGameDefinition('X01'));
    assert.deepEqual(validateResponse('getGameDefinition', status, answer.json()), { ok: true }, code);
  }
});

test('BE-05 a request without a valid bearer token answers 401 UNAUTHENTICATED and does not reach Gameplay', async (t) => {
  const { access, calls } = await processes(t);
  const headers = [{}, { authorization: 'Bearer token-c' }, { authorization: 'token-a' }, { authorization: 'Basic token-a' }, { authorization: 'Bearer ' }];
  for (const [operationId, url] of [['listGames', '/api/v1/games'], ['getGameDefinition', '/api/v1/games/X01']]) {
    for (const header of headers) {
      const answer = await access.inject({ method: 'GET', url: url!, headers: header });
      assert.equal(answer.statusCode, 401, `${url} ${JSON.stringify(header)}`);
      assert.equal(answer.json().code, 'UNAUTHENTICATED');
      assert.deepEqual(validateResponse(operationId!, 401, answer.json()), { ok: true });
    }
  }
  assert.equal(calls(), 0);
});

test('BE-05 Client access does not start without a known identity mode', async (t) => {
  const entry = fileURLToPath(new URL('../src/access/server.ts', import.meta.url));
  for (const mode of [undefined, 'dartshopper']) {
    const env: Record<string, string> = { ...process.env, ...ENV, PORT: '0', GAMEPLAY_INTERNAL_URL: 'http://127.0.0.1:1' } as Record<string, string>;
    if (mode) env.IDENTITY_MODE = mode;
    else delete env.IDENTITY_MODE;
    const child = spawn(process.execPath, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (out += chunk));
    const outcome = await new Promise<string>((resolve) => {
      child.on('exit', (code) => resolve(`exit ${code}`));
      child.stdout.on('data', () => out.includes('listening') && resolve('listening'));
    });
    assert.equal(outcome, 'exit 1', `IDENTITY_MODE ${mode}: ${out}`);
    assert.match(out, /IDENTITY_MODE/);
  }
});

test('BE-02 an unreachable Gameplay answers 503 DEPENDENCY_UNAVAILABLE, retryable', async (t) => {
  const { access } = await processes(t, 'http://127.0.0.1:1');
  for (const [operationId, url] of [['listGames', '/api/v1/games'], ['getGameDefinition', '/api/v1/games/X01']]) {
    const answer = await access.inject({ method: 'GET', url: url!, headers: VALID });
    assert.equal(answer.statusCode, 503, url);
    assert.equal(answer.json().code, 'DEPENDENCY_UNAVAILABLE');
    assert.equal(answer.json().retryable, true);
    assert.deepEqual(validateResponse(operationId!, 503, answer.json()), { ok: true });
  }
});

test('BE-02 Gameplay answering outside the contract answers 503 DEPENDENCY_UNAVAILABLE', async (t) => {
  // A stand-in for Gameplay whose definition lacks every field but code.
  const outside = Fastify();
  outside.get('/internal/games/:gameCode', async () => ({ code: 'X01' }));
  const address = await outside.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => outside.close());
  const { access } = await processes(t, address);
  const answer = await access.inject({ method: 'GET', url: '/api/v1/games/X01', headers: VALID });
  assert.equal(answer.statusCode, 503);
  assert.equal(answer.json().code, 'DEPENDENCY_UNAVAILABLE');
  assert.equal(answer.json().retryable, true);
  assert.deepEqual(validateResponse('getGameDefinition', 503, answer.json()), { ok: true });
});
