// Runs a command under the local database lock (BE-19): `node scripts/with-db-lock.mjs <command> [args...]`. Verify
// runs that start together (the builder and the reviewers) take turns with their database and queue steps. The lock
// is a PostgreSQL session advisory lock on DB_ADMIN_URL, so a run that dies releases it with its connection.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import pg from 'pg';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: node scripts/with-db-lock.mjs <command> [args...]');
  process.exit(2);
}
// DB_ADMIN_URL from the shell, otherwise from .env.example; the command gets the environment unchanged.
const file = new URL('../.env.example', import.meta.url);
const url = process.env.DB_ADMIN_URL ?? (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')).DB_ADMIN_URL : undefined);
// A fixed lock; the tests of this script give a name of their own.
const key = process.env.WITH_DB_LOCK_KEY ?? 'gameon:verify:database';

const client = new pg.Client({ connectionString: url });
await client.connect();
const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS got', [key]);
if (!rows[0].got) {
  console.log('with-db-lock: waiting for another run to finish its database steps');
  await client.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
}
console.log('with-db-lock: lock held');
const status = await new Promise((resolve) => {
  const child = spawn(command, args, { stdio: 'inherit' });
  child.on('error', (error) => (console.error(`with-db-lock: ${error.message}`), resolve(127)));
  child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
});
await client.end();
process.exit(status);
