// Dispatch to the gameplay FIFO queue (BE-24): a game's recorded commands go out in dispatch order, grouped by the
// game and deduplicated by the command. A failed send stops the game's dispatch, so later positions wait; the next
// call starts again at the failed command. An advisory lock keeps two dispatches of one game from overlapping.
import { SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type pg from 'pg';

export interface QueueMessage {
  groupId: string;
  deduplicationId: string;
  body: string;
}
export type Send = (message: QueueMessage) => Promise<void>;

export function sqsSend(sqs: SQSClient, queueUrl: string): Send {
  return async ({ groupId, deduplicationId, body }) => {
    await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageGroupId: groupId, MessageDeduplicationId: deduplicationId, MessageBody: body }));
  };
}

// Sends the game's recorded commands and returns how many went out; a failed send is thrown after the stop.
export async function dispatch(db: pg.Pool, send: Send, gameId: string): Promise<number> {
  const client = await db.connect();
  const lock = `gameon:dispatch:${gameId}`;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [lock]);
    try {
      const { rows } = await client.query<{ command_id: string }>(
        `SELECT command_id FROM gameplay.commands WHERE game_id = $1 AND admission = 'RECORDED' ORDER BY dispatch_position`,
        [gameId],
      );
      for (const { command_id: commandId } of rows) {
        await send({ groupId: gameId, deduplicationId: commandId, body: JSON.stringify({ gameId, commandId }) });
        await client.query(`UPDATE gameplay.commands SET admission = 'QUEUED' WHERE game_id = $1 AND command_id = $2`, [gameId, commandId]);
      }
      return rows.length;
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lock]);
    }
  } finally {
    client.release();
  }
}
