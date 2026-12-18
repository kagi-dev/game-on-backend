import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { admit, loadCommand } from '../../src/gameplay/admission.ts';
import { inputHandler } from '../../src/gameplay/inputs.ts';
import { accept, expire, reject } from '../../src/gameplay/outcome.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { publishPass, startPublisher, type Publication } from '../../src/gameplay/publisher.ts';
import { sessionStore } from '../../src/gameplay/store.ts';
import { bundledSchema } from '../../src/shared/contract.ts';
import { roleUrl } from './local-env.ts';
import { playground, turn } from './play.ts';

const field = await playground('publications');
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
const terminalCommand = ajv.compile(bundledSchema('TerminalCommand'));
const sessionUpdate = ajv.compile(bundledSchema('SessionUpdate'));

type Row = { seq: number; kind: string; revision: number | null; payload: any };
const recordsOf = async (gameId: string): Promise<Row[]> =>
  (await field.db.query('SELECT seq::int, kind, revision::int, payload FROM gameplay.publications WHERE game_id = $1 ORDER BY seq', [gameId])).rows;
const outcomesOf = (rows: Row[], commandId: string) => rows.filter((row) => row.kind === 'COMMAND_OUTCOME' && row.payload.commandId === commandId);
const changesOf = (rows: Row[], commandId: string) => rows.filter((row) => row.kind === 'STATE_CHANGED' && row.payload.events.some((event: any) => event.commandId === commandId));

// A pool that runs `atCommit` in place of each COMMIT: it can make the commit fail, or commit and then look.
function onCommit(pool: pg.Pool, atCommit: (commit: () => Promise<unknown>) => Promise<unknown>): pg.Pool {
  return {
    connect: async () => {
      const client = await pool.connect();
      return new Proxy(client, {
        get: (target, key) =>
          key === 'query'
            ? (text: unknown, ...rest: unknown[]) => (text === 'COMMIT' ? atCommit(() => target.query('COMMIT')) : (target.query as any)(text, ...rest))
            : typeof (target as any)[key] === 'function' ? (target as any)[key].bind(target) : (target as any)[key],
      });
    },
  } as unknown as pg.Pool;
}
const failingCommit = (pool: pg.Pool) => onCommit(pool, () => Promise.reject(new Error('the commit fails')));

test('BE-37 every terminal outcome and change leaves its publication record in the same transaction', async () => {
  const gameId = await field.match();

  // An input accepted in a transaction that is rolled back leaves no record at all.
  const now = await field.view(gameId);
  const before = await recordsOf(gameId);
  const command = { gameId, commandId: `cmd-${randomUUID()}`, kind: 'INPUT', payload: turn('T20', 'T20', 'T20'), baseRevision: now.revision, context: now.currentTurn.context };
  await admit(field.db, command, 15000);
  const stored = (await sessionStore(field.db).load(gameId))!;
  const handled = await inputHandler(systemPorts)((await loadCommand(field.db, gameId, command.commandId))!, stored);
  assert.ok('next' in handled);
  await assert.rejects(accept(failingCommit(field.db), { gameId, commandId: command.commandId, baseRevision: stored.revision, next: handled.next, acceptedInput: handled.acceptedInput }), /the commit fails/);
  assert.deepEqual(await recordsOf(gameId), before, 'no record of the rolled-back commit');
  assert.equal((await field.view(gameId)).revision, now.revision);
  // The rolled-back command is still pending; it gets an outcome now, so a later dispatch does not play it.
  await reject(field.db, gameId, command.commandId, { code: 'INVALID_GAME_INPUT', message: 'test: rolled back', retryable: false });

  // An accepted input leaves its outcome and its change, and both are there the moment its transaction commits:
  // read from another connection right after COMMIT, before anything else can run.
  const next = await field.view(gameId);
  const turnCommand = { gameId, commandId: `cmd-${randomUUID()}`, kind: 'INPUT', payload: turn('T20', 'T20', 'T20'), baseRevision: next.revision, context: next.currentTurn.context };
  await admit(field.db, turnCommand, 15000);
  const current = (await sessionStore(field.db).load(gameId))!;
  const turnHandled = await inputHandler(systemPorts)((await loadCommand(field.db, gameId, turnCommand.commandId))!, current);
  assert.ok('next' in turnHandled);
  // The first COMMIT is the accept transaction's own; what anything committed later wrote is not looked at.
  let atCommit: Row[] | undefined;
  const committing = onCommit(field.db, async (commit) => {
    await commit();
    atCommit ??= await recordsOf(gameId);
  });
  const answer = (await accept(committing, { gameId, commandId: turnCommand.commandId, baseRevision: current.revision, next: turnHandled.next, acceptedInput: turnHandled.acceptedInput }))!;
  assert.ok(answer !== 'conflict' && answer.status === 'ACCEPTED', JSON.stringify(answer));
  assert.ok(atCommit);
  const [outcome] = outcomesOf(atCommit, turnCommand.commandId);
  assert.ok(outcome && terminalCommand(outcome.payload), JSON.stringify(terminalCommand.errors ?? atCommit));
  assert.deepEqual(outcome.payload, answer);
  const [change] = changesOf(atCommit, turnCommand.commandId);
  assert.ok(change && sessionUpdate(change.payload), JSON.stringify(sessionUpdate.errors ?? atCommit));
  const update = change.payload as any;
  assert.deepEqual([change.revision, update.session.revision], [answer.revision, answer.revision]);
  const types = update.events.map((event: any) => event.type);
  assert.ok(types.includes('INPUT_ACCEPTED') && types.includes('TURN_COMPLETED'), JSON.stringify(types));
  assert.equal(update.events.find((event: any) => event.type === 'INPUT_ACCEPTED').inputId, answer.acceptedInputId);
});

test('BE-37 a rejection and an expiry publish an outcome and no change', async () => {
  const gameId = await field.match();
  const old = (await field.view(gameId)).currentTurn.context;
  assert.equal((await field.input(gameId, turn('T20', 'T20', 'T20'))).body.status, 'ACCEPTED');
  const now = await field.view(gameId);
  const changes = async () => (await recordsOf(gameId)).filter((row) => row.kind === 'STATE_CHANGED').length;
  const changed = await changes();
  const rejected = await field.request('POST', `/api/v1/sessions/${gameId}/inputs`, { commandId: `cmd-${randomUUID()}`, baseRevision: now.revision, context: old, input: turn('S1', 'S1', 'S1') });
  let status = rejected.json();
  for (let i = 0; status.status === 'PENDING' && i < 80; i++, await sleep(100)) status = (await field.request('GET', `/api/v1/sessions/${gameId}/commands/${status.commandId}`)).json();
  assert.equal(status.status, 'REJECTED', JSON.stringify(status));

  // A command whose message never arrives expires.
  const late = { gameId, commandId: `cmd-${randomUUID()}`, kind: 'INPUT', payload: turn('S1', 'S1', 'S1'), baseRevision: now.revision, context: now.currentTurn.context };
  await admit(field.db, late, 1);
  await sleep(50);
  assert.equal((await expire(field.db, gameId, late.commandId))?.status, 'EXPIRED');

  const rows = await recordsOf(gameId);
  for (const [commandId, expected] of [[status.commandId, 'REJECTED'], [late.commandId, 'EXPIRED']]) {
    const outcomes = outcomesOf(rows, commandId);
    assert.deepEqual(outcomes.map((row) => row.payload.status), [expected], JSON.stringify(rows));
    assert.ok(terminalCommand(outcomes[0]!.payload), JSON.stringify(terminalCommand.errors));
    assert.deepEqual(changesOf(rows, commandId), [], 'no change');
  }
  assert.equal(await changes(), changed, 'no STATE_CHANGED record at all for the rejection and the expiry');
});

test('BE-41 the publisher delivers in order, retries, and moves its progress only after delivery', async () => {
  const gameId = await field.match();
  assert.equal((await field.input(gameId, turn('T20', 'T20', 'T20'))).body.status, 'ACCEPTED');
  const expected = (await recordsOf(gameId)).map((row) => row.seq);
  assert.ok(expected.length >= 4, JSON.stringify(expected));
  const name = `test-${randomUUID()}`;
  const progress = async () => (await field.db.query('SELECT last_seq::int FROM gameplay.publication_progress WHERE destination = $1 AND game_id = $2', [name, gameId])).rows[0]?.last_seq ?? null;
  let tries = 0;
  const delivered: number[] = [];
  const destination = {
    name,
    async deliver(to: string, records: Publication[]) {
      assert.equal(to, gameId);
      if (++tries <= 2) throw new Error('the destination is down');
      delivered.push(...records.map((record) => record.seq));
    },
  };
  await publishPass(field.db, destination, gameId);
  await publishPass(field.db, destination, gameId);
  assert.deepEqual([delivered, await progress()], [[], null], 'nothing moves while the destination fails');
  await publishPass(field.db, destination, gameId);
  await publishPass(field.db, destination, gameId);
  assert.deepEqual(delivered, expected, 'all, in order, each once');
  assert.equal(await progress(), expected.at(-1));
});

test('BE-41 a failing destination never holds up play', async () => {
  const gameId = await field.match();
  const timed = async (beds: string[]) => {
    const started = Date.now();
    const answer = await field.input(gameId, turn(...beds));
    assert.deepEqual([answer.status, answer.body.status], [200, 'ACCEPTED']);
    return Date.now() - started;
  };
  // The usual speed: an input with no publisher running.
  const usual = Math.max(await timed(['S1', 'S1', 'S1']), await timed(['S1', 'S1', 'S1']));

  // A destination that hangs for 3 seconds on every delivery and then fails; inputs arrive while it hangs.
  let tries = 0;
  const destination = { name: `down-${randomUUID()}`, deliver: async () => { tries++; await sleep(3000); throw new Error('down'); } };
  const publisher = startPublisher(field.db, destination, 50, gameId);
  try {
    for (let i = 0; tries === 0 && i < 100; i++) await sleep(20);
    assert.equal(tries, 1, 'a delivery is under way');
    for (const beds of [['T20', 'T20', 'T20'], ['S1', 'S1', 'S1']]) {
      const took = await timed(beds);
      assert.ok(took < usual + 1000, `answered in ${took} ms, usually ${usual} ms`);
    }
    assert.equal(tries, 1, 'the inputs came while the first delivery still hung');
  } finally {
    await publisher.stop();
  }
});

test('BE-37 two outcomes of one game at the same moment get consecutive publication numbers', async () => {
  const gameId = await field.match();
  const now = await field.view(gameId);
  const commands = Array.from({ length: 20 }, () => ({ gameId, commandId: `cmd-${randomUUID()}`, kind: 'INPUT', payload: turn('S1', 'S1', 'S1'), baseRevision: now.revision, context: now.currentTurn.context }));
  for (const command of commands) await admit(field.db, command, 15000);
  // The session is gone, as for a NOT_FOUND rejection (the foreign key bypassed as the administrator).
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  try {
    await admin.query('BEGIN');
    await admin.query('SET LOCAL session_replication_role = replica');
    await admin.query('DELETE FROM gameplay.sessions WHERE game_id = $1', [gameId]);
    await admin.query('COMMIT');
  } finally {
    await admin.end();
  }
  const before = (await recordsOf(gameId)).length;

  // Two rejections at a time, each through its own pool.
  const other = new pg.Pool({ connectionString: roleUrl('gameplay') });
  const error = { code: 'NOT_FOUND', message: 'the session is gone', retryable: false };
  try {
    for (let i = 0; i < commands.length; i += 2) {
      const pair = await Promise.allSettled([reject(field.db, gameId, commands[i]!.commandId, error), reject(other, gameId, commands[i + 1]!.commandId, error)]);
      assert.deepEqual(pair.map((settled) => settled.status), ['fulfilled', 'fulfilled'], JSON.stringify(pair.map((settled) => 'reason' in settled && String(settled.reason))));
    }
  } finally {
    await other.end();
  }
  const seqs = (await recordsOf(gameId)).map((row) => row.seq);
  assert.equal(seqs.length, before + commands.length, 'both records of every pair exist');
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'consecutive numbers');
});
