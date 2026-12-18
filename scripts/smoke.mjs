// The smoke test of the new services (BE-19): Gameplay's api and worker and Client access, started from dist/ with the
// local values on free ports; then /livez of each, GET /api/v1/games, and a session against the dartbot created,
// started and played for one MANUAL_TURN through /api/v1; then all three stopped. Exit 1 on any failure.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const values = (service) => ({ ...process.env, ...parseEnv(readFileSync('.env.example', 'utf8')), ...parseEnv(readFileSync(`.env.${service}.example`, 'utf8')) });
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const token = `smoke-${randomUUID().slice(0, 8)}`;
const children = [];
let stopping = false;

function fail(reason) {
  console.error(`smoke: ${reason}`);
  stopping = true;
  for (const { child } of children) child.kill('SIGTERM');
  process.exit(1);
}

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

function start(name, file, env) {
  const child = spawn(process.execPath, [file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  child.on('exit', (code) => stopping || fail(`${name} exited with code ${code}: ${output.slice(-500)}`));
  children.push({ name, child });
}

// The value `check` gives once it is truthy, tried every 100 ms; after `ms` the smoke test fails naming what is missing.
async function until(what, check, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await check().catch(() => undefined);
    if (value) return value;
  }
  return fail(`no ${what} within ${ms / 1000} seconds`);
}

const [gameplayPort, accessPort] = [await freePort(), await freePort()];
const [gameplayUrl, accessUrl] = [`http://127.0.0.1:${gameplayPort}`, `http://127.0.0.1:${accessPort}`];
const gameplayEnv = { ...values('gameplay'), PORT: String(gameplayPort), CLIENT_ACCESS_INTERNAL_URL: accessUrl };
start('gameplay api', 'dist/src/gameplay/server.js', gameplayEnv);
start('gameplay worker', 'dist/src/gameplay/worker-main.js', gameplayEnv);
start('client access', 'dist/src/access/server.js', { ...values('access'), PORT: String(accessPort), GAMEPLAY_INTERNAL_URL: gameplayUrl, IDENTITY_MODE: 'dev', DEV_TOKENS: `${token}:smoke-player` });

for (const [name, url] of [['gameplay', gameplayUrl], ['client access', accessUrl]]) {
  const live = await until(`/livez of ${name}`, async () => (await fetch(`${url}/livez`)).json());
  if (live.version !== version) fail(`${name} /livez answers version ${live.version}, not ${version}`);
}

async function api(method, path, body, headers = {}) {
  const answer = await fetch(`${accessUrl}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: answer.status, body: await answer.json() };
}

const games = await api('GET', '/games');
if (games.status !== 200 || !games.body.some?.((game) => game.code === 'X01')) fail(`GET /api/v1/games answered ${games.status}: ${JSON.stringify(games.body)}`);

const setup = {
  game: 'X01',
  configuration: { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } },
  participantMode: 'INDIVIDUAL',
  inputMethod: 'MANUAL',
  competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'DARTBOT', level: 1 }] }],
};
const created = await api('POST', '/sessions', setup, { 'idempotency-key': `smoke-${randomUUID()}` });
if (created.status !== 201) fail(`createSession answered ${created.status}: ${JSON.stringify(created.body)}`);
const gameId = created.body.id;
const [self] = created.body.competitors;
const view = async () => (await api('GET', `/sessions/${gameId}`)).body;

// A command through /api/v1 and its outcome, read with getCommandStatus while it is pending; it must be ACCEPTED.
async function accepted(what, path, body) {
  const sent = await api('POST', `/sessions/${gameId}/${path}`, { commandId: `smoke-${randomUUID()}`, ...body });
  if (sent.status !== 200 && sent.status !== 202) fail(`${what} answered ${sent.status}: ${JSON.stringify(sent.body)}`);
  const outcome = await until(`outcome of ${what}`, async () => {
    const status = sent.body.status === 'PENDING' ? (await api('GET', `/sessions/${gameId}/commands/${sent.body.commandId}`)).body : sent.body;
    return status.status !== 'PENDING' && status;
  });
  if (outcome.status !== 'ACCEPTED') fail(`${what} was ${outcome.status}: ${JSON.stringify(outcome.error ?? outcome)}`);
}

await accepted('SET_FIRST_THROWER', 'commands', { baseRevision: (await view()).revision, action: 'SET_FIRST_THROWER', competitorId: self.id, throwerId: self.members[0].id });
await accepted('START', 'commands', { baseRevision: (await view()).revision, action: 'START' });
const before = await view();
const turn = { type: 'MANUAL_TURN', darts: ['T20', 'T20', 'T20'].map((bed) => ({ type: 'BOARD_HIT', bed })) };
await accepted('MANUAL_TURN', 'inputs', { baseRevision: before.revision, context: before.currentTurn.context, input: turn });
// The dartbot's visit follows through the worker; then the human is to throw again.
const after = await until("the dartbot's visit", async () => {
  const now = await view();
  return now.revision >= before.revision + 2 && now.currentTurn?.context.competitorId === self.id && now;
});
if (after.state.competitors[self.id].remaining !== 321) fail(`the human's remaining score is ${after.state.competitors[self.id].remaining}, not 321`);

stopping = true;
await Promise.all(children.map(({ child }) => new Promise((resolve) => (child.exitCode !== null ? resolve() : (child.once('exit', resolve), child.kill('SIGTERM'))))));
console.log(`smoke: ok (gameplay ${gameplayPort}, client access ${accessPort}; session ${gameId} played against the dartbot)`);
