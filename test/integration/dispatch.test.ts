import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import pg from 'pg';
import { admit } from '../../src/gameplay/admission.ts';
import { dispatch, sqsSend, type Send } from '../../src/gameplay/dispatch.ts';
import { sessionStore } from '../../src/gameplay/store.ts';
import { servicePasswords } from '../../src/shared/config.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';
import { testQueue } from './queue.ts';

const db = new pg.Pool({ connectionString: roleUrl('gameplay') });
const queue = await testQueue('dispatch');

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

const admissions = async (gameId: string) =>
  (await db.query('SELECT command_id, admission FROM gameplay.commands WHERE game_id = $1 ORDER BY dispatch_position', [gameId])).rows.map((row) => row.admission);

test("BE-24 dispatch sends a game's commands in order and stops at a failed send", async () => {
  const gameId = `wu27-${randomUUID()}`;
  await sessionStore(db).create({ gameId, ownerUserId: 'user-1', gameCode: 'X01', rulesVersion: '2', configuration: {}, status: 'ACTIVE', engineRecord: { entries: [] } });
  const ids = ['cmd-1', 'cmd-2', 'cmd-3'].map((id) => `${id}-${randomUUID().slice(0, 8)}`);
  for (const commandId of ids) {
    await admit(db, { gameId, commandId, kind: 'INPUT', payload: { commandId }, baseRevision: 0, context: {} }, 15000);
  }
  const send = sqsSend(queue.sqs, queue.queueUrl);
  const failing: Send = async (message) => {
    if (message.deduplicationId === ids[1]) throw new Error('send failed');
    await send(message);
  };
  await assert.rejects(dispatch(db, failing, gameId));
  assert.deepEqual(await admissions(gameId), ['QUEUED', 'RECORDED', 'RECORDED']);
  assert.equal(await dispatch(db, send, gameId), 2);
  assert.deepEqual(await admissions(gameId), ['QUEUED', 'QUEUED', 'QUEUED']);

  // The queue holds the three, in dispatch order, grouped by the game and deduplicated by the command.
  const received: { group?: string; dedup?: string; body?: string }[] = [];
  for (let attempt = 0; attempt < 5 && received.length < 3; attempt++) {
    const { Messages = [] } = await queue.sqs.send(
      new ReceiveMessageCommand({ QueueUrl: queue.queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 1, MessageSystemAttributeNames: ['MessageGroupId', 'MessageDeduplicationId'] }),
    );
    received.push(...Messages.map((message) => ({ group: message.Attributes?.MessageGroupId, dedup: message.Attributes?.MessageDeduplicationId, body: message.Body })));
  }
  assert.deepEqual(received, ids.map((commandId) => ({ group: gameId, dedup: commandId, body: JSON.stringify({ gameId, commandId }) })));

  // The same command sent again within the deduplication window makes no second message.
  await send({ groupId: gameId, deduplicationId: ids[0]!, body: JSON.stringify({ gameId, commandId: ids[0] }) });
  assert.deepEqual(await queue.counts(), { visible: 0, inFlight: 3 });
});
