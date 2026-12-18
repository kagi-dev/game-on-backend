import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/entry.ts', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8' });

test('BE-01 an unknown execution role stops with the list of roles', () => {
  for (const [service, roles] of [['gameplay', 'api, worker, migrate, db-init'], ['client-access', 'api, migrate']] as const) {
    const unknown = run(service, 'nonsense');
    assert.equal(unknown.status, 1, unknown.stderr);
    assert.ok(unknown.stderr.includes('nonsense') && unknown.stderr.includes(roles), unknown.stderr);
    const none = run(service);
    assert.equal(none.status, 1, none.stderr);
    assert.ok(none.stderr.includes(roles), none.stderr);
  }
  const service = run('scoring', 'api');
  assert.equal(service.status, 1, service.stderr);
  assert.ok(service.stderr.includes('client-access, gameplay'), service.stderr);
});
