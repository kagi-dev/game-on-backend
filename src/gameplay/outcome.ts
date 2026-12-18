// One terminal outcome per command (BE-31, BE-17). Each step locks the command row; only a pending command changes,
// and a command that already has an outcome returns it unchanged. Acceptance commits the session's next state in
// the same transaction, against the revision it read and before the deadline on the database clock.
import type pg from 'pg';
import { inTransaction, recordCommand, statusOf, type CommandRow, type CommandStatus } from './admission.ts';
import { publishChange, publishOutcome } from './publications.ts';
import { sessionStore, type NextState } from './store.ts';

type Row = CommandRow & { overdue: boolean };

async function onPending(db: pg.Pool, gameId: string, commandId: string, step: (client: pg.PoolClient, row: Row) => Promise<CommandStatus | 'conflict'>) {
  return inTransaction(db, async (client) => {
    const { rows } = await client.query<CommandRow>('SELECT * FROM gameplay.commands WHERE game_id = $1 AND command_id = $2 FOR UPDATE', [gameId, commandId]);
    const row = rows[0];
    if (!row) return null;
    if (row.status !== 'PENDING') return statusOf(row);
    // The deadline is read after the lock is held: an expression in the locking SELECT is evaluated before its wait.
    const { rows: due } = await client.query<{ overdue: boolean }>('SELECT $1::timestamptz <= clock_timestamp() AS overdue', [row.processing_deadline]);
    return step(client, { ...row, overdue: due[0]!.overdue });
  });
}

async function record(client: pg.PoolClient, row: Row, outcome: CommandStatus): Promise<CommandStatus> {
  await client.query('UPDATE gameplay.commands SET status = $3, outcome = $4::jsonb, resolved_at = clock_timestamp() WHERE game_id = $1 AND command_id = $2', [
    row.game_id,
    row.command_id,
    outcome.status,
    JSON.stringify(outcome),
  ]);
  // Every terminal outcome leaves its publication record in the same transaction (BE-37).
  await publishOutcome(client, outcome);
  return outcome;
}

const expired = (client: pg.PoolClient, row: Row) =>
  record(client, row, { gameId: row.game_id, commandId: row.command_id, status: 'EXPIRED', processingDeadline: row.processing_deadline.toISOString() });

// An accepted input is written in the same transaction as the commit (BE-17), and the outcome names it.
// It keeps the engine log entries it made (BE-35); a correction marks the input it replaces or voids.
export type AcceptedInput = { inputId: string; input: unknown; entrySeqs: number[] };
export type Corrected = { inputId: string; as: 'REPLACED' | 'VOIDED' };

// A bot that is to throw after the commit: its visit is admitted as a generated command in the same transaction, with
// the id bot-<revision>, so a repeated commit can never admit a second visit for the same moment (BE-09).
export type BotDue = { context: unknown; deadlineMs: number };

export function accept(
  db: pg.Pool,
  command: { gameId: string; commandId: string; baseRevision: number; next: NextState; acceptedInput?: AcceptedInput; corrected?: Corrected; bot?: BotDue },
): Promise<CommandStatus | 'conflict' | null> {
  return onPending(db, command.gameId, command.commandId, async (client, row) => {
    if (row.overdue) return expired(client, row);
    const before = await sessionStore(client).load(command.gameId);
    const committed = await sessionStore(client).commit(command.gameId, command.baseRevision, command.next);
    if (committed.status === 'conflict') return 'conflict';
    const accepted = command.acceptedInput;
    if (accepted) {
      await client.query('INSERT INTO gameplay.inputs (input_id, game_id, command_id, revision, input, entry_seqs) VALUES ($1, $2, $3, $4, $5::jsonb, $6)', [
        accepted.inputId,
        row.game_id,
        row.command_id,
        committed.revision,
        JSON.stringify(accepted.input),
        accepted.entrySeqs,
      ]);
    }
    if (command.corrected) {
      const { inputId, as } = command.corrected;
      await client.query('UPDATE gameplay.inputs SET corrected = $3, corrected_by = $4 WHERE game_id = $1 AND input_id = $2', [row.game_id, inputId, as, row.command_id]);
    }
    if (command.bot) {
      const { revision } = committed;
      await recordCommand(client, { gameId: row.game_id, commandId: `bot-${revision}`, kind: 'BOT_VISIT', payload: {}, baseRevision: revision, context: command.bot.context }, command.bot.deadlineMs);
    }
    const { next, acceptedInput, corrected } = command;
    await publishChange(client, before!, { commandId: row.command_id, revision: committed.revision, next, acceptedInput, corrected }, new Date().toISOString());
    return record(client, row, { gameId: row.game_id, commandId: row.command_id, status: 'ACCEPTED', revision: committed.revision, ...(accepted ? { acceptedInputId: accepted.inputId } : {}) });
  });
}

export async function reject(db: pg.Pool, gameId: string, commandId: string, error: { code: string; message: string; retryable: boolean }): Promise<CommandStatus | null> {
  const result = await onPending(db, gameId, commandId, (client, row) => record(client, row, { gameId, commandId, status: 'REJECTED', error }));
  return result === 'conflict' ? null : result;
}

export async function expire(db: pg.Pool, gameId: string, commandId: string): Promise<CommandStatus | null> {
  const result = await onPending(db, gameId, commandId, async (client, row) => (row.overdue ? expired(client, row) : statusOf(row)));
  return result === 'conflict' ? null : result;
}

export async function commandStatus(db: pg.Pool, gameId: string, commandId: string): Promise<CommandStatus | null> {
  const { rows } = await db.query<CommandRow>('SELECT * FROM gameplay.commands WHERE game_id = $1 AND command_id = $2', [gameId, commandId]);
  return rows[0] ? statusOf(rows[0]) : null;
}

const POLL_MS = 25;

// The command's status once it has an outcome, read every 25 ms for at most limitMs and never past its deadline;
// otherwise the pending status (BE-31). Reading PostgreSQL works across instances without anything extra.
export async function awaitOutcome(db: pg.Pool, gameId: string, commandId: string, limitMs = 500): Promise<CommandStatus | null> {
  let status = await commandStatus(db, gameId, commandId);
  if (status?.status !== 'PENDING') return status;
  const end = Math.min(Date.now() + limitMs, Date.parse(status.processingDeadline as string));
  while (status?.status === 'PENDING' && Date.now() + POLL_MS <= end) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    status = await commandStatus(db, gameId, commandId);
  }
  return status;
}
