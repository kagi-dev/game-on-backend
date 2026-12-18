import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

// Builds the images and runs them, which takes minutes: only with RUN_IMAGE_TESTS=1, never in verify.
const root = fileURLToPath(new URL('../../', import.meta.url));
const run = process.env.RUN_IMAGE_TESTS === '1';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', cwd: root });

// A database of its own on the local PostgreSQL, so every role starts from nothing and no shared data is touched.
const id = randomUUID().slice(0, 8);
const database = `gameon_images_${id}`;
const local = parseEnv(readFileSync(`${root}.env.example`, 'utf8'));
const onDatabase = (url: string) => Object.assign(new URL(url), { pathname: `/${database}` }).toString();

// A service's local values, as `npm run start:<service>` reads them, on the test's own database, with the host's
// address as the containers see it.
function envOf(service: string, extra: Record<string, string> = {}): string[] {
  const values = { ...local, ...parseEnv(readFileSync(`${root}.env.${service}.example`, "utf8")), ...extra } as Record<string, string>;
  for (const key of ['DATABASE_URL', 'DB_ADMIN_URL']) if (values[key]) values[key] = onDatabase(values[key]);
  return Object.entries(values).flatMap(([key, value]) => ['-e', `${key}=${String(value).replace(/localhost|127\.0\.0\.1/g, 'host.docker.internal')}`]);
}
async function admin(sql: string) {
  const client = new pg.Client({ connectionString: local.DB_ADMIN_URL });
  await client.connect();
  await client.query(sql).finally(() => client.end());
}

const network = `gameon-images-${id}`;
const started: string[] = [];
after(async () => {
  if (!run) return;
  for (const name of started) docker('rm', '-f', name);
  docker('network', 'rm', network);
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
});

async function answerOf(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  for (let i = 0; i < 60; i++, await sleep(500)) {
    try {
      const answer = await fetch(url, { headers });
      return { status: answer.status, body: await answer.json() };
    } catch {}
  }
  throw new Error(`no answer from ${url}`);
}

test('BE-19 the images build and start each execution role against the local environment', { skip: !run && 'set RUN_IMAGE_TESTS=1' }, async () => {
  // npm run images builds both, tagged with the short commit.
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const built = spawnSync('npm', ['run', 'images'], { cwd: root, encoding: 'utf8' });
  console.log(built.stdout.slice(-3000), built.stderr.slice(-3000));
  assert.equal(built.status, 0, 'npm run images builds both images');
  const [access, gameplay] = [`client-access:${commit}`, `gameplay:${commit}`];
  const version = JSON.parse(readFileSync(`${root}package.json`, 'utf8')).version;

  // No .env file, no test/ or src/ sources, and a user that is not root.
  for (const image of [access, gameplay]) {
    const inside = docker('run', '--rm', '--entrypoint', 'sh', image, '-c', 'id -u; ls -A /app; find / -name ".env*" -not -path "/proc/*" 2>/dev/null');
    const [uid, ...rest] = inside.stdout.trim().split('\n');
    console.log(`${image}: uid ${uid}; ${rest.join(' ')}`);
    assert.notEqual(uid, '0', `${image} runs as root`);
    assert.ok(!rest.some((line) => line === 'test' || line === 'src' || line.includes('.env')), `${image}: ${rest.join(' ')}`);
  }

  // In the order of the README, on an empty database: db-init once, then migrate per service, twice. The first run
  // applies and reports every migration file of the service; the second applies nothing.
  await admin(`CREATE DATABASE ${database}`);
  const initialized = docker('run', '--rm', ...envOf('gameplay'), gameplay, 'db-init');
  console.log(`${gameplay} db-init: ${initialized.stdout.trim()} ${initialized.stderr.trim()}`);
  assert.equal(initialized.status, 0, initialized.stderr);
  for (const [image, service] of [[gameplay, 'gameplay'], [access, 'access']] as const) {
    const files = readdirSync(`${root}migrations/${service}`).filter((file) => file.endsWith('.sql')).sort();
    const runs = [1, 2].map(() => docker('run', '--rm', ...envOf(service), image, 'migrate'));
    runs.forEach((migrated, i) => console.log(`${image} migrate (${i + 1}): ${migrated.stdout.trim()} ${migrated.stderr.trim()}`));
    assert.deepEqual(runs.map((migrated) => migrated.status), [0, 0], runs.map((migrated) => migrated.stderr).join('\n'));
    assert.equal(runs[0]!.stdout.trim(), `migrate ${service} as gameon_${service}: ${files.join(', ')}`);
    assert.equal(runs[1]!.stdout.trim(), `migrate ${service} as gameon_${service}: up to date`);
  }

  // An unknown role stops with exit code 1 and the roles.
  const unknown = docker('run', '--rm', gameplay, 'nonsense');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /api, worker, migrate, db-init/);

  // api of both and the worker on one network; Client access reaches Gameplay by its container name.
  assert.equal(docker('network', 'create', network).status, 0);
  const name = (role: string) => `${network}-${role}`;
  const start = (role: string, image: string, env: string[], command: string, ports: string[] = []) => {
    started.push(name(role));
    const result = docker('run', '-d', '--name', name(role), '--network', network, ...ports, ...env, image, command);
    assert.equal(result.status, 0, result.stderr);
  };
  start('gameplay-api', gameplay, envOf('gameplay', { PORT: '3000' }), 'api', ['-p', '127.0.0.1::3000']);
  start('gameplay-worker', gameplay, envOf('gameplay', { CLIENT_ACCESS_INTERNAL_URL: `http://${name('access-api')}:3000` }), 'worker');
  start('access-api', access, envOf('access', { PORT: '3000', GAMEPLAY_INTERNAL_URL: `http://${name('gameplay-api')}:3000`, IDENTITY_MODE: 'dev', DEV_TOKENS: 'image-test:player-image-test' }), 'api', ['-p', '127.0.0.1::3000']);
  const portOf = (role: string) => docker('port', name(role), '3000').stdout.trim().split('\n')[0]!.split(':').at(-1);

  const gameplayLive = await answerOf(`http://127.0.0.1:${portOf('gameplay-api')}/livez`);
  const accessLive = await answerOf(`http://127.0.0.1:${portOf('access-api')}/livez`);
  console.log(`livez: gameplay ${JSON.stringify(gameplayLive)}, client-access ${JSON.stringify(accessLive)}`);
  assert.deepEqual([gameplayLive.status, gameplayLive.body.version, accessLive.status, accessLive.body.version], [200, version, 200, version]);
  const games = await answerOf(`http://127.0.0.1:${portOf('access-api')}/api/v1/games`, { authorization: 'Bearer image-test' });
  console.log(`games: ${JSON.stringify(games)}`);
  assert.equal(games.status, 200);
  assert.ok(Array.isArray(games.body) && games.body.some((game: any) => game.code === 'X01'), JSON.stringify(games.body));
  const worker = docker('logs', name('gameplay-worker'));
  console.log(`worker: ${worker.stdout.trim()} ${worker.stderr.trim()}`);
  assert.match(worker.stdout, /gameplay worker receiving/);
});
