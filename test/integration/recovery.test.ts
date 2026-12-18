import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { DeleteMessageCommand, ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import pg from 'pg';
import { admit } from '../../src/gameplay/admission.ts';
import { dispatch, sqsSend } from '../../src/gameplay/dispatch.ts';
import { commandStatus } from '../../src/gameplay/outcome.ts';
import { startRecovery } from '../../src/gameplay/recovery.ts';
import { buildServer } from '../../src/gameplay/server.ts';
import { sessionStore } from '../../src/gameplay/store.ts';
import { startWorker } from '../../src/gameplay/worker.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';
import { testQueue } from './queue.ts';

const db = new pg.Pool({ connectionString: roleUrl('gameplay') });
const queue = await testQueue('recovery');
const send = sqsSend(queue.sqs, queue.queueUrl);

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  const client = await db.connect();
  await migrate(client, 'gameplay').finally(() => client.release());
});
after(async () => {
  await queue.remove();
  await db.end();
});

async function newGame(): Promise<string> {
  const gameId = `wu27b-${randomUUID()}`;
  await sessionStore(db).create({ gameId, ownerUserId: 'user-1', gameCode: 'X01', rulesVersion: '2', configuration: {}, status: 'ACTIVE', engineRecord: { entries: [] } });
  return gameId;
}

const command = (gameId: string, kind = 'INPUT') => ({ gameId, commandId: `cmd-${randomUUID()}`, kind, payload: {}, baseRevision: 0, context: {} });

const admission = async (gameId: string, commandId: string) =>
  (await db.query('SELECT admission FROM gameplay.commands WHERE game_id = $1 AND command_id = $2', [gameId, commandId])).rows[0]?.admission;

// Waits until the condition holds, for at most the given time; returns whether it did.
async function eventually(condition: () => Promise<boolean>, ms = 6000): Promise<boolean> {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) if (await condition()) return true;
  return condition();
}

test('BE-24 recovery sends a command whose send failed, in dispatch order', async (t) => {
  const failing = buildServer(loadConfig(process.env), { db, send: async () => { throw new Error('queue unavailable'); } });
  t.after(() => failing.close());
  const gameId = await newGame();
  const [first, second] = [command(gameId), command(gameId)];
  for (const sent of [first, second]) {
    const answer = await failing.inject({ method: 'POST', url: `/internal/sessions/${gameId}/commands`, payload: sent });
    assert.equal(answer.statusCode, 202);
  }
  assert.deepEqual([await admission(gameId, first.commandId), await admission(gameId, second.commandId)], ['RECORDED', 'RECORDED']);

  // A queue of its own, and every message deleted once read: in a FIFO queue the next message of a game stays back
  // while the previous one is in flight, so reading without deleting makes the order depend on timing (WU27c).
  const own = await testQueue('recovery-order');
  t.after(() => own.remove());
  const recovery = startRecovery(db, sqsSend(own.sqs, own.queueUrl));
  t.after(() => recovery.stop());
  assert.ok(await eventually(async () => (await admission(gameId, second.commandId)) === 'QUEUED'), 'recovery sends the recorded commands');
  // Recovery also sends other games' recorded commands: read and delete until this game's two are in.
  const bodies: string[] = [];
  for (const until = Date.now() + 15000; Date.now() < until && bodies.filter((b) => b.includes(gameId)).length < 2; ) {
    const { Messages = [] } = await own.sqs.send(new ReceiveMessageCommand({ QueueUrl: own.queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 1 }));
    for (const message of Messages) {
      bodies.push(message.Body ?? '');
      await own.sqs.send(new DeleteMessageCommand({ QueueUrl: own.queueUrl, ReceiptHandle: message.ReceiptHandle }));
    }
  }
  // Both commands, first before second, each once.
  assert.deepEqual(bodies.filter((b) => b.includes(gameId)), [first, second].map(({ commandId }) => JSON.stringify({ gameId, commandId })));
});

test('BE-31 recovery expires an overdue command whose message never arrived', async (t) => {
  const gameId = await newGame();
  const overdue = command(gameId);
  await admit(db, overdue, 100);
  // Marked as sent although no message went out: the message never arrived.
  await db.query(`UPDATE gameplay.commands SET admission = 'QUEUED' WHERE game_id = $1 AND command_id = $2`, [gameId, overdue.commandId]);
  const recovery = startRecovery(db, send);
  t.after(() => recovery.stop());
  assert.ok(await eventually(async () => (await commandStatus(db, gameId, overdue.commandId))?.status === 'EXPIRED'), 'recovery expires it');
  assert.equal((await sessionStore(db).load(gameId))?.revision, 0);
});

test('BE-31 a message the worker cannot use is deleted and does not block its game', async (t) => {
  // A queue of its own: the recovery tests above also sent other games' commands to the file's queue.
  const own = await testQueue('unusable');
  const send = sqsSend(own.sqs, own.queueUrl);
  t.after(() => own.remove());
  const worker = startWorker({
    db,
    sqs: own.sqs,
    queueUrl: own.queueUrl,
    waitSeconds: 1,
    handlers: { INPUT: async () => ({ next: { status: 'ACTIVE', engineRecord: { entries: ['handled'] } } }) },
  });
  t.after(() => worker.stop());

  // An unreadable message first in the game's group, then a real command of the same game.
  const gameId = await newGame();
  await send({ groupId: gameId, deduplicationId: `garbage-${randomUUID()}`, body: 'not a command' });
  const next = command(gameId);
  await admit(db, next, 15000);
  await dispatch(db, send, gameId);
  assert.ok(await eventually(async () => (await commandStatus(db, gameId, next.commandId))?.status === 'ACCEPTED'), 'the next command is handled');

  // A command whose session has gone (the foreign key is bypassed as the administrator to make that state).
  const orphanGame = await newGame();
  const orphan = command(orphanGame);
  await admit(db, orphan, 15000);
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  try {
    await admin.query('BEGIN');
    await admin.query('SET LOCAL session_replication_role = replica');
    await admin.query('DELETE FROM gameplay.sessions WHERE game_id = $1', [orphanGame]);
    await admin.query('COMMIT');
  } finally {
    await admin.end();
  }
  await dispatch(db, send, orphanGame);
  assert.ok(await eventually(async () => (await commandStatus(db, orphanGame, orphan.commandId))?.status === 'REJECTED'), 'the orphan is rejected');
  assert.equal(((await commandStatus(db, orphanGame, orphan.commandId))?.error as { code: string }).code, 'NOT_FOUND');
  assert.ok(await eventually(async () => {
    const counts = await own.counts();
    return counts.visible === 0 && counts.inFlight === 0;
  }), 'every message is deleted');
});
