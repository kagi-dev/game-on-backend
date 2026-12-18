import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import pg from 'pg';
import './local-env.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

// Client access's migration entry point as `npm run migrate:access` starts it, with its own values.
async function migrateAccess(): Promise<string> {
  try {
    // A clean environment, as the npm script has: --env-file never overrides a variable that is already set.
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--env-file=.env.example', '--env-file=.env.access.example', 'src/access/migrate.ts'], { cwd: root, env: { PATH: process.env.PATH } });
    return stdout + stderr;
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; message: string };
    return `${failed.stdout ?? ''}${failed.stderr ?? ''}${failed.message}`;
  }
}

test('BE-15 Client access runs its own migrations with its own role', async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  try {
    // verify has already migrated: take the table and its record away, so this run must create it itself.
    await admin.query('DROP TABLE IF EXISTS access.creations');
    await admin.query(`DELETE FROM access.schema_migrations WHERE name = '001_creations.sql'`).catch(() => {});
    assert.match(await migrateAccess(), /migrate access as gameon_access: 001_creations\.sql/);
    const { rows } = await admin.query(`SELECT tableowner FROM pg_tables WHERE schemaname = 'access' AND tablename = 'creations'`);
    assert.deepEqual(rows, [{ tableowner: 'gameon_access' }]);
  } finally {
    await admin.end();
  }
  assert.match(await migrateAccess(), /migrate access as gameon_access: up to date/);
});
