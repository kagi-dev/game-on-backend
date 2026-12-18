// Gameplay's migrations with Gameplay's own database role, then stop (BE-15). Run once before a release
// (`npm run migrate:gameplay` locally); the advisory lock in migrate() covers two runs that overlap.
import pg from 'pg';
import { loadConfig, pgSsl } from '../shared/config.ts';
import { migrate } from '../shared/migrate.ts';

try {
  const config = loadConfig(process.env);
  const client = new pg.Client({ connectionString: config.databaseUrl, ssl: pgSsl(config.pgSslMode) });
  await client.connect();
  try {
    const role = (await client.query<{ role: string }>('SELECT current_user AS role')).rows[0]!.role;
    const applied = await migrate(client, 'gameplay');
    console.log(`migrate gameplay as ${role}: ${applied.length > 0 ? applied.join(', ') : 'up to date'}`);
  } finally {
    await client.end();
  }
} catch (failure) {
  console.error(`migrate gameplay: ${(failure as Error).message}`);
  process.exit(1);
}
