import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { admit, type CommandInput } from '../../src/gameplay/admission.ts';
import { accept, commandStatus, expire, reject } from '../../src/gameplay/outcome.ts';
import { sessionStore } from '../../src/gameplay/store.ts';
import { servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';

// Two pools with Gameplay's own role stand for two Gameplay instances.
const [one, two] = [new pg.Pool({ connectionString: roleUrl('gameplay') }), new pg.Pool({ connectionString: roleUrl('gameplay') })] as [pg.Pool, pg.Pool];
const DEADLINE_MS = 15000;

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  const client = await one.connect();
  await migrate(client, 'gameplay').finally(() => client.release());
});
after(() => Promise.all([one.end(), two.end()]));

async function newGame(): Promise<string> {
  const gameId = `wu26-${randomUUID()}`;
  await sessionStore(one).create({ gameId, ownerUserId: 'user-1', gameCode: 'X01', rulesVersion: '2', configuration: {}, status: 'ACTIVE', engineRecord: { entries: [] } });
  return gameId;
}

const command = (gameId: string, commandId = `cmd-${randomUUID()}`, baseRevision = 0): CommandInput => ({
  gameId,
  commandId,
  kind: 'INPUT',
  payload: { type: 'VISIT_SCORE', total: 60, dartsThrown: 3, outcome: 'NORMAL', checkoutAttempts: 0 },
  baseRevision,
  context: { competitorId: 'player-1', turnId: 'turn-1' },
});

// The stored row as the database has it, for checks that a step changed nothing.
async function row(gameId: string, commandId: string) {
  return (await one.query('SELECT * FROM gameplay.commands WHERE game_id = $1 AND command_id = $2', [gameId, commandId])).rows[0];
}

const next = (label: string) => ({ status: 'ACTIVE', engineRecord: { entries: [label] } });
const PENDING = (status: unknown) => validateResponse('submitInput', 202, status);
const TERMINAL = (status: unknown) => validateResponse('submitInput', 200, status);

test('BE-31 a new command is recorded pending with its deadline and dispatch position', async () => {
  const gameId = await newGame();
  const sent = command(gameId);
  const admitted = await admit(one, sent, DEADLINE_MS);
  assert.equal(admitted.result, 'admitted');
  assert.ok(admitted.result === 'admitted');
  assert.deepEqual(PENDING(admitted.status), { ok: true });
  assert.deepEqual({ ...admitted.status, processingDeadline: undefined }, { gameId, commandId: sent.commandId, status: 'PENDING', admission: 'RECORDED', processingDeadline: undefined });
  const stored = await row(gameId, sent.commandId);
  assert.equal(stored.processing_deadline.getTime() - stored.admitted_at.getTime(), DEADLINE_MS);
  assert.equal(new Date(admitted.status.processingDeadline as string).getTime(), stored.processing_deadline.getTime());
  assert.equal(Number(stored.dispatch_position), 1);
  assert.deepEqual([stored.kind, stored.payload, Number(stored.base_revision), stored.context], [sent.kind, sent.payload, sent.baseRevision, sent.context]);
  assert.match(stored.fingerprint, /^[0-9a-f]{64}$/);
});

test('BE-31 a repeated command returns its recorded status, and another payload under the same identity is a conflict', async () => {
  const gameId = await newGame();
  const sent = command(gameId);
  const admitted = await admit(one, sent, DEADLINE_MS);
  assert.equal(admitted.result, 'admitted');
  const recorded = admitted.result === 'admitted' ? admitted.status : null;
  // The same command again, with its keys in another order: the same fingerprint.
  const reordered = { ...sent, context: { turnId: 'turn-1', competitorId: 'player-1' } };
  assert.deepEqual(await admit(two, reordered, DEADLINE_MS), { result: 'repeat', status: recorded });
  const stored = await row(gameId, sent.commandId);
  for (const changed of [
    { ...sent, payload: { ...(sent.payload as object), total: 61 } },
    { ...sent, baseRevision: 1 },
    { ...sent, context: { competitorId: 'player-2', turnId: 'turn-1' } },
  ]) {
    assert.deepEqual(await admit(one, changed, DEADLINE_MS), { result: 'conflict' });
  }
  assert.deepEqual(await row(gameId, sent.commandId), stored);
  const count = async () => Number((await one.query('SELECT count(*) FROM gameplay.commands WHERE game_id = $1', [gameId])).rows[0].count);
  assert.equal(await count(), 1);

  const error = { code: 'INVALID_GAME_INPUT', message: 'Not a valid visit.', retryable: false };
  const rejected = await reject(one, gameId, sent.commandId, error);
  assert.deepEqual(await admit(two, sent, DEADLINE_MS), { result: 'repeat', status: rejected });
  assert.equal(await count(), 1);
  assert.deepEqual(await admit(one, command(`wu26-${randomUUID()}`), DEADLINE_MS), { result: 'not-found' });
});

test('BE-24 commands of one game admitted together get consecutive dispatch positions', async () => {
  const [gameId, other] = [await newGame(), await newGame()];
  const commands = [command(gameId), command(gameId), command(gameId)];
  const results = await Promise.all(commands.map((sent, index) => admit(index % 2 === 0 ? one : two, sent, DEADLINE_MS)));
  assert.deepEqual(results.map((result) => result.result), ['admitted', 'admitted', 'admitted']);
  const positions = (await one.query('SELECT dispatch_position FROM gameplay.commands WHERE game_id = $1 ORDER BY dispatch_position', [gameId])).rows;
  assert.deepEqual(positions.map((position) => Number(position.dispatch_position)), [1, 2, 3]);
  assert.equal((await admit(two, command(other), DEADLINE_MS)).result, 'admitted');
  assert.equal(Number((await row(other, (await one.query('SELECT command_id FROM gameplay.commands WHERE game_id = $1', [other])).rows[0].command_id)).dispatch_position), 1);
});

test('BE-17 acceptance commits the next revision only against the revision read', async () => {
  const gameId = await newGame();
  const [first, stale] = [command(gameId), command(gameId)];
  await admit(one, first, DEADLINE_MS);
  await admit(one, stale, DEADLINE_MS);
  const accepted = await accept(two, { gameId, commandId: first.commandId, baseRevision: 0, next: next('first') });
  assert.deepEqual(accepted, { gameId, commandId: first.commandId, status: 'ACCEPTED', revision: 1 });
  assert.deepEqual(TERMINAL(accepted), { ok: true });
  assert.deepEqual(await commandStatus(one, gameId, first.commandId), accepted);
  assert.deepEqual(await sessionStore(one).load(gameId).then((session) => [session?.revision, session?.engineRecord]), [1, { entries: ['first'] }]);

  const before = await row(gameId, stale.commandId);
  assert.equal(await accept(one, { gameId, commandId: stale.commandId, baseRevision: 0, next: next('stale') }), 'conflict');
  assert.deepEqual(await row(gameId, stale.commandId), before);
  assert.deepEqual(await sessionStore(one).load(gameId).then((session) => [session?.revision, session?.engineRecord]), [1, { entries: ['first'] }]);
  assert.equal(await commandStatus(one, gameId, `cmd-${randomUUID()}`), null);
});

test('BE-17 acceptance and expiry at the deadline: exactly one wins', async () => {
  const gameId = await newGame();
  const raced = command(gameId);
  await admit(one, raced, 50);
  await sleep(80);
  const results = await Promise.all([
    accept(one, { gameId, commandId: raced.commandId, baseRevision: 0, next: next('raced') }),
    expire(two, gameId, raced.commandId),
  ]);
  const final = await commandStatus(one, gameId, raced.commandId);
  assert.ok(final && ['ACCEPTED', 'EXPIRED'].includes(final.status), JSON.stringify(final));
  assert.deepEqual(results, [final, final]);
  const revision = (await sessionStore(one).load(gameId))?.revision;
  assert.equal(revision, final.status === 'ACCEPTED' ? 1 : 0);

  const late = command(gameId, undefined, revision);
  await admit(one, late, 50);
  await sleep(80);
  const answer = await accept(one, { gameId, commandId: late.commandId, baseRevision: revision!, next: next('late') });
  assert.equal(answer !== 'conflict' && answer?.status, 'EXPIRED');
  assert.equal((await sessionStore(one).load(gameId))?.revision, revision);
});

test('BE-31 a command with an outcome keeps it, and every status validates against the contract', async () => {
  const gameId = await newGame();
  const [accepted, rejected, expired] = [command(gameId), command(gameId), command(gameId)];
  for (const sent of [accepted, rejected]) await admit(one, sent, DEADLINE_MS);
  await admit(one, expired, 50);
  await sleep(80);
  const outcomes = [
    await accept(one, { gameId, commandId: accepted.commandId, baseRevision: 0, next: next('accepted') }),
    await reject(one, gameId, rejected.commandId, { code: 'INVALID_GAME_INPUT', message: 'Not a valid visit.', retryable: false }),
    await expire(one, gameId, expired.commandId),
  ];
  assert.deepEqual(outcomes.map((outcome) => outcome !== 'conflict' && outcome?.status), ['ACCEPTED', 'REJECTED', 'EXPIRED']);
  for (const outcome of outcomes) assert.deepEqual(TERMINAL(outcome), { ok: true }, JSON.stringify(outcome));

  const sents = [accepted, rejected, expired];
  for (const [index, sent] of sents.entries()) {
    const stored = await row(gameId, sent.commandId);
    const again = [
      await accept(two, { gameId, commandId: sent.commandId, baseRevision: 1, next: next('again') }),
      await reject(two, gameId, sent.commandId, { code: 'STALE_CONTEXT', message: 'Too late.', retryable: false }),
      await expire(two, gameId, sent.commandId),
    ];
    assert.deepEqual(again, [outcomes[index], outcomes[index], outcomes[index]], sent.commandId);
    assert.deepEqual(await row(gameId, sent.commandId), stored);
  }
  assert.equal((await sessionStore(one).load(gameId))?.revision, 1);
});

test('BE-17 acceptance that waits for the command lock past the deadline records EXPIRED', async () => {
  const gameId = await newGame();
  const sent = command(gameId);
  await admit(one, sent, 1000);
  // Another instance holds the command row while the deadline, a second ahead, passes.
  const holder = await two.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM gameplay.commands WHERE game_id = $1 AND command_id = $2 FOR UPDATE', [gameId, sent.commandId]);
    const accepting = accept(one, { gameId, commandId: sent.commandId, baseRevision: 0, next: next('too late') });
    await sleep(1300);
    await holder.query('COMMIT');
    const answer = await accepting;
    assert.equal(answer !== 'conflict' && answer?.status, 'EXPIRED', JSON.stringify(answer));
    assert.equal((await sessionStore(one).load(gameId))?.revision, 0);
  } finally {
    holder.release();
  }
});

test('BE-24 admission waits for the session row lock', async () => {
  const gameId = await newGame();
  // Another instance holds the session row: an admission of the same game must wait for it. FOR NO KEY UPDATE
  // conflicts with admit's FOR UPDATE but not with the foreign key check of its insert (FOR KEY SHARE), so only
  // admit's own lock makes it wait.
  const holder = await two.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM gameplay.sessions WHERE game_id = $1 FOR NO KEY UPDATE', [gameId]);
    const admitting = admit(one, command(gameId), DEADLINE_MS);
    const early = await Promise.race([admitting.then(() => 'finished'), sleep(300).then(() => 'waiting')]);
    assert.equal(early, 'waiting');
    await holder.query('COMMIT');
    assert.equal((await admitting).result, 'admitted');
  } finally {
    holder.release();
  }
});
