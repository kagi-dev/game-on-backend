import './local-env.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../scripts/with-db-lock.mjs', import.meta.url));
// A lock of its own for each test: a verify run holds the real one while its integration tests run.
const KEY = () => `gameon:test:${randomUUID()}`;

// One with-db-lock call; resolves with its exit code and what it printed.
function locked(key: string, code: string): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, process.execPath, '-e', code], { env: { ...process.env, WITH_DB_LOCK_KEY: key } });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (status) => resolve({ status, output }));
  });
}
const times = (output: string, mark: string) => [...output.matchAll(new RegExp(`${mark} (\\d+)`, 'g'))].map((match) => Number(match[1]));

test('BE-19 the database lock lets one verify run its database steps at a time', async () => {
  const key = KEY();
  const work = `console.log('start', Date.now()); setTimeout(() => console.log('end', Date.now()), 2000);`;
  const runs = await Promise.all([locked(key, work), locked(key, work)]);
  assert.deepEqual(runs.map((run) => run.status), [0, 0], runs.map((run) => run.output).join('\n'));
  const spans = runs.map((run) => ({ start: times(run.output, 'start')[0] ?? NaN, end: times(run.output, 'end')[0] ?? NaN })).sort((a, b) => a.start - b.start);
  assert.ok(spans[1]!.start >= spans[0]!.end, `the second starts after the first ends: ${JSON.stringify(spans)}`);
  assert.match(runs.map((run) => run.output).join('\n'), /waiting/i, 'one call says it waits');
});

test('BE-19 a failing command passes its exit code on and releases the lock', async () => {
  const key = KEY();
  // The failing command holds the lock for a second; a call started meanwhile waits, and runs as soon as it fails.
  const failing = locked(key, `setTimeout(() => (console.log('end', Date.now()), process.exit(3)), 1000);`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const next = await locked(key, `console.log('ran', Date.now())`);
  const failed = await failing;
  assert.equal(failed.status, 3, failed.output);
  assert.deepEqual([next.status, /waiting/i.test(next.output)], [0, true], next.output);
  const [end, ran] = [times(failed.output, 'end')[0] ?? NaN, times(next.output, 'ran')[0] ?? NaN];
  assert.ok(ran >= end && ran - end < 1500, `the next call runs right after the failure: end ${end}, ran ${ran}`);
});
