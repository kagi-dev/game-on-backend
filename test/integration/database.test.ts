import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { servicePasswords } from '../../src/shared/config.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';

const ADMIN = process.env.DB_ADMIN_URL!;
const SERVICES = ['access', 'gameplay', 'reporting', 'scoring'];
const SNAPSHOT = `SELECT n.nspname AS schema, r.rolname AS owner, r.rolcanlogin AS login, n.nspacl::text AS acl
  FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE n.nspname = ANY($1) ORDER BY n.nspname`;

async function withClient<T>(url: string, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

// The PostgreSQL error code of an attempt, or 'ok'.
async function outcome(attempt: () => Promise<unknown>): Promise<string> {
  try {
    await attempt();
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const init = () => withClient(ADMIN, (client) => initDatabase(client, servicePasswords(process.env)));
const snapshot = () => withClient(ADMIN, async (client) => (await client.query(SNAPSHOT, [SERVICES])).rows);

test('BE-15 the initializer creates a schema and a role per service and can run twice', async () => {
  await init();
  const first = await snapshot();
  assert.deepEqual(first.map(({ schema, owner, login }) => [schema, owner, login]), SERVICES.map((service) => [service, `gameon_${service}`, true]));
  for (const service of SERVICES) assert.equal(await outcome(() => withClient(roleUrl(service), (client) => client.query('SELECT 1'))), 'ok', service);
  await init();
  assert.deepEqual(await snapshot(), first);
});

test("BE-15 the gameplay role cannot use another service's schema", async () => {
  await init();
  const read = await outcome(() => withClient(roleUrl('gameplay'), (client) => client.query('SELECT * FROM access.sessions')));
  const create = await outcome(() => withClient(roleUrl('gameplay'), (client) => client.query('CREATE TABLE access.intruder (n int)')));
  // 42501: insufficient privilege.
  assert.deepEqual([read, create], ['42501', '42501']);
});

test('BE-15 migrations apply once and in order, also when two instances start them together', async (t) => {
  await init();
  const gameplay = await outcome(() => withClient(roleUrl('gameplay'), (client) => migrate(client, 'gameplay')));
  const table = await withClient(ADMIN, async (client) => (await client.query(`SELECT to_regclass('gameplay.sessions')::text AS name`)).rows[0].name);
  assert.equal(table, 'gameplay.sessions', `migrate gameplay: ${gameplay}`);
  assert.deepEqual(await withClient(roleUrl('gameplay'), (client) => migrate(client, 'gameplay')), []);

  // A throwaway schema and folder: the second file needs the first, and a file applied twice would insert twice.
  const schema = `migrate_probe_${process.pid}`;
  const dir = mkdtempSync(join(tmpdir(), 'gameon-migrations-'));
  writeFileSync(join(dir, '001_table.sql'), `CREATE TABLE ${schema}.applied (file text);`);
  writeFileSync(join(dir, '002_row.sql'), `INSERT INTO ${schema}.applied VALUES ('002');`);
  await withClient(ADMIN, (client) => client.query(`CREATE SCHEMA ${schema}`));
  t.after(async () => {
    rmSync(dir, { recursive: true, force: true });
    await withClient(ADMIN, (client) => client.query(`DROP SCHEMA ${schema} CASCADE`));
  });
  const runs = await Promise.all([1, 2].map(() => withClient(ADMIN, (client) => migrate(client, schema, dir))));
  assert.deepEqual(runs.flat().sort(), ['001_table.sql', '002_row.sql']);
  const rows = await withClient(ADMIN, async (client) => (await client.query(`SELECT file FROM ${schema}.applied`)).rows);
  assert.deepEqual(rows, [{ file: '002' }]);
  assert.deepEqual(await withClient(ADMIN, (client) => migrate(client, schema, dir)), []);
});
