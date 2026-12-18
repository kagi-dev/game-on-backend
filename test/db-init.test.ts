import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('BE-15 the initializer stops before connecting when a service password is missing', async (t) => {
  // A listener in place of PostgreSQL: any connection the initializer makes is counted.
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const passwords = { DB_PASSWORD_ACCESS: 'secret-access-1', DB_PASSWORD_GAMEPLAY: 'secret-gameplay-2', DB_PASSWORD_REPORTING: 'secret-reporting-3' };
  const env = { PATH: process.env.PATH ?? '', DB_ADMIN_URL: `postgres://admin:secret-admin-0@127.0.0.1:${port}/gameon`, ...passwords };
  const entry = fileURLToPath(new URL('../src/shared/db-init.ts', import.meta.url));
  const child = spawn(process.execPath, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (out += chunk));
  const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
  assert.equal(code, 1, out);
  assert.match(out, /DB_PASSWORD_SCORING/);
  assert.equal(connections, 0);
  for (const secret of [...Object.values(passwords), 'secret-admin-0']) assert.ok(!out.includes(secret), 'no password in the output');
});
