// The migration runner (BE-15): the files of migrations/<service>/ in name order, each in its own transaction,
// recorded in <service>.schema_migrations. An advisory lock per service makes instances that start together
// apply each file once.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { rootDir } from './paths.ts';

export async function migrate(client: pg.ClientBase, service: string, dir = join(rootDir, 'migrations', service)): Promise<string[]> {
  const schema = client.escapeIdentifier(service);
  const lock = `gameon:migrate:${service}`;
  await client.query('SELECT pg_advisory_lock(hashtext($1))', [lock]);
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ name: string }>(`SELECT name FROM ${schema}.schema_migrations`)).rows.map((row) => row.name));
    const applied: string[] = [];
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(dir, name), 'utf8'));
        await client.query(`INSERT INTO ${schema}.schema_migrations (name) VALUES ($1)`, [name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lock]);
  }
}
