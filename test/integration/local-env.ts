import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

// The integration tests run against the local environment of `npm run env:up`, with the values of .env.example
// unless the shell sets its own. Import this module for its effect, before reading process.env.
const file = fileURLToPath(new URL('../../.env.example', import.meta.url));
if (existsSync(file)) process.loadEnvFile(file);

// The URL of a service's own database role: the administrator's address with gameon_<service> and its password.
export function roleUrl(service: string): string {
  const url = new URL(process.env.DB_ADMIN_URL!);
  url.username = `gameon_${service}`;
  url.password = process.env[`DB_PASSWORD_${service.toUpperCase()}`] ?? '';
  return url.toString();
}

// One service's values: .env.example with .env.<service>.example on top, as that service's entry point reads them.
export function serviceEnv(service: string): Record<string, string | undefined> {
  const own = fileURLToPath(new URL(`../../.env.${service}.example`, import.meta.url));
  return { ...process.env, ...(existsSync(own) ? parseEnv(readFileSync(own, 'utf8')) : {}) };
}
