import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildServer } from '../../src/access/server.ts';
import pg from 'pg';
import { loadConfig } from '../../src/shared/config.ts';
import { serviceEnv } from './local-env.ts';

// Client access with its own values (.env.access.example) and its own pool.
const access = (env: Record<string, string | undefined>) => {
  const config = loadConfig(env);
  return buildServer(config, { db: new pg.Pool({ connectionString: config.databaseUrl }) });
};

test('BE-01 readyz answers 200 when the database and the queue answer', async (t) => {
  const app = access(serviceEnv('access'));
  t.after(() => app.close());
  const ready = await app.inject({ method: 'GET', url: '/readyz' });
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(ready.json(), { status: 'ready' });
});

test('BE-01 readyz answers 503 naming the database when it cannot be reached', async (t) => {
  // Nothing listens on port 1; the queue of the local environment does answer.
  const app = access({ ...serviceEnv('access'), DATABASE_URL: 'postgres://gameon:none@127.0.0.1:1/gameon' });
  t.after(() => app.close());
  const ready = await app.inject({ method: 'GET', url: '/readyz' });
  assert.equal(ready.statusCode, 503);
  assert.deepEqual(ready.json(), { status: 'unavailable', failed: ['database'] });
});
