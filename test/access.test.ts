import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { test } from 'node:test';
import { buildServer as buildAccess } from '../src/access/server.ts';
import { buildServer as buildGameplay } from '../src/gameplay/server.ts';
import { loadConfig } from '../src/shared/config.ts';

const versionOf = (file: string): string => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).version;

// livez touches neither the database, the queue nor Gameplay, so these addresses are never contacted.
const config = loadConfig({
  DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  AWS_REGION: 'eu-central-1',
  GAMEPLAY_QUEUE_URL: 'http://127.0.0.1:1/queue/none.fifo',
  OBJECTS_BUCKET: 'none',
  GAMEPLAY_INTERNAL_URL: 'http://127.0.0.1:1',
  IDENTITY_MODE: 'dev',
  DEV_TOKENS: 'token-a:user-a',
});

// Gameplay, where the engine lives, answers the three versions; Client access answers the backend version (WU24b).
test('BE-01 livez answers 200 with the backend, engine and dartbot versions, outside /api/v1', async (t) => {
  const gameplay = buildGameplay(config, { db: new pg.Pool({ connectionString: config.databaseUrl }), send: async () => {} });
  const access = buildAccess(config, { db: new pg.Pool({ connectionString: config.databaseUrl }) });
  t.after(async () => {
    await gameplay.close();
    await access.close();
  });
  const version = versionOf('package.json');
  const fromGameplay = await gameplay.inject({ method: 'GET', url: '/livez' });
  assert.equal(fromGameplay.statusCode, 200);
  assert.deepEqual(fromGameplay.json(), { status: 'ok', version, engineVersion: '0.3.0', dartbotVersion: versionOf('vendor/dartbot/package.json') });
  const fromAccess = await access.inject({ method: 'GET', url: '/livez' });
  assert.equal(fromAccess.statusCode, 200);
  assert.deepEqual(fromAccess.json(), { status: 'ok', version });
  assert.equal((await gameplay.inject({ method: 'GET', url: '/api/v1/livez' })).statusCode, 404);
  assert.equal((await access.inject({ method: 'GET', url: '/api/v1/livez', headers: { authorization: 'Bearer token-a' } })).statusCode, 404);
});
