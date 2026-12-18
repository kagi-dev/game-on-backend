// The database initializer (BE-15), run with the administrator's access: per service a login role gameon_<service>
// and a schema <service> owned by it. A role gets no rights on another service's schema. Running it again changes
// nothing but a changed password. Run with `npm run db:init`; it never prints a password.
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { SERVICES, loadDbInitConfig, pgSsl, type Service } from './config.ts';

export async function initDatabase(client: pg.ClientBase, passwords: Record<Service, string>): Promise<void> {
  await client.query('BEGIN');
  try {
    // Two initializers started together wait for each other.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('gameon:db-init'))`);
    for (const service of SERVICES) {
      const role = `gameon_${service}`;
      const exists = ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount ?? 0) > 0;
      // format() quotes the role and the password as PostgreSQL itself does.
      const statement = exists ? 'ALTER ROLE %I LOGIN PASSWORD %L' : 'CREATE ROLE %I LOGIN PASSWORD %L';
      const { rows } = await client.query<{ sql: string }>('SELECT format($1, $2::text, $3::text) AS sql', [statement, role, passwords[service]]);
      await client.query(rows[0]!.sql);
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${client.escapeIdentifier(service)} AUTHORIZATION ${client.escapeIdentifier(role)}`);
      await client.query(`ALTER SCHEMA ${client.escapeIdentifier(service)} OWNER TO ${client.escapeIdentifier(role)}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = loadDbInitConfig(process.env);
    const client = new pg.Client({ connectionString: config.adminUrl, ssl: pgSsl(config.pgSslMode) });
    await client.connect();
    try {
      await initDatabase(client, config.passwords);
    } finally {
      await client.end();
    }
    console.log(`db-init: schemas and roles ready for ${SERVICES.join(', ')}`);
  } catch (failure) {
    console.error(`db-init: ${(failure as Error).message}`);
    process.exit(1);
  }
}
