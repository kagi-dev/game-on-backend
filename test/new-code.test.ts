import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { rootDir } from '../src/shared/paths.ts';

// The new code of the rebuild (from WU23): one folder per service and the shared folder. The old backend is not new code.
const NEW_CODE = ['src/access', 'src/gameplay', 'src/scoring', 'src/reporting', 'src/shared'];

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]));
}

test('BE-01 only the engine adapter imports from vendor in the new code', () => {
  const sources = NEW_CODE.flatMap((dir) => files(join(rootDir, dir))).filter((file) => file.endsWith('.ts'));
  assert.ok(sources.some((file) => file.endsWith(join('src', 'gameplay', 'engine.ts'))));
  // A string literal naming vendor: an import or export from it, or a path into it.
  const reaching = sources.filter((file) => /['"`][^'"`\n]*\bvendor\b/.test(readFileSync(file, 'utf8'))).map((file) => relative(rootDir, file));
  assert.deepEqual(reaching, ['src/gameplay/engine.ts']);
});

test('BE-01 shared code imports no service folder', () => {
  const shared = files(join(rootDir, 'src', 'shared')).filter((file) => file.endsWith('.ts'));
  assert.ok(shared.length > 0);
  // import ... from '...', import '...' and import('...') of a service folder.
  const service = /(?:\bfrom|\bimport)\s*\(?\s*['"`]\.\.\/(access|gameplay|scoring|reporting)\//;
  const importing = shared.filter((file) => service.test(readFileSync(file, 'utf8'))).map((file) => relative(rootDir, file));
  assert.deepEqual(importing, []);
});
