// The entry point of a service's container image (BE-01, BE-19): `entry <service> <role>`. The image fixes the
// service, the container's command gives the role, and the role's module runs as the main module, as `node <file>`
// runs it locally. Configuration comes from the environment only.
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROLES: Record<string, Record<string, string>> = {
  'client-access': { api: 'access/server', migrate: 'access/migrate' },
  gameplay: { api: 'gameplay/server', worker: 'gameplay/worker-main', migrate: 'gameplay/migrate', 'db-init': 'shared/db-init' },
};

const [service = '', role = ''] = process.argv.slice(2);
const roles = ROLES[service];
if (!roles) {
  console.error(`unknown service "${service}"; services: ${Object.keys(ROLES).join(', ')}`);
  process.exit(1);
}
if (!roles[role]) {
  console.error(`${service}: unknown execution role "${role}"; roles: ${Object.keys(roles).join(', ')}`);
  process.exit(1);
}
// From src/ the modules are .ts, from dist/src/ .js.
const file = fileURLToPath(new URL(`./${roles[role]}${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url));
process.argv[1] = file;
await import(pathToFileURL(file).href);
