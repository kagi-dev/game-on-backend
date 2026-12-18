// Publication records (BE-37): written in the transaction of every terminal outcome and every committed change, with
// a sequence per game, for the publisher to deliver (BE-41). A change carries the contract's SessionUpdate: the session
// after the commit and its events, the engine's own outcomes among them.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { CommandStatus } from './admission.ts';
import { apply, rebuildFromExport, type LogExport } from './engine.ts';
import type { AcceptedInput, Corrected } from './outcome.ts';
import { sessionView } from './sessions.ts';
import { sessionStore, type NextState, type StoredSession } from './store.ts';

type Event = { type: string; competitorId?: string; inputId?: string; relatedInputId?: string };
const ENGINE_EVENTS: Record<string, string> = { visitCompleted: 'TURN_COMPLETED', bust: 'BUST', legWon: 'LEG_WON' };

async function insert(client: pg.PoolClient, gameId: string, kind: string, revision: number | null, eventId: string, payload: unknown) {
  // A lock per game for the rest of the transaction numbers a game's records one after the other, also when the
  // session row is gone (a NOT_FOUND rejection has no row to lock; WU35c).
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gameon:publications:${gameId}`]);
  await client.query(
    `INSERT INTO gameplay.publications (game_id, seq, event_id, kind, revision, payload)
     VALUES ($1, (SELECT coalesce(max(seq), 0) + 1 FROM gameplay.publications WHERE game_id = $1), $2, $3, $4, $5::jsonb)`,
    [gameId, eventId, kind, revision, JSON.stringify(payload)],
  );
}

// Every terminal outcome, as the contract's TerminalCommand.
export const publishOutcome = (client: pg.PoolClient, outcome: CommandStatus) =>
  insert(client, outcome.gameId, 'COMMAND_OUTCOME', (outcome.revision as number | undefined) ?? null, randomUUID(), outcome);

// The engine's outcomes of the entries the change added: the new entries applied again on the log before them.
function engineEvents(before: unknown, after: unknown): Event[] {
  if (!after) return [];
  const log = after as LogExport;
  const known = before ? (before as LogExport).entries.length : 0;
  const base = rebuildFromExport({ ...log, entries: log.entries.slice(0, known) });
  if (!base.ok) return [];
  let session = base.session;
  const events: Event[] = [];
  for (const { command, at, actor } of log.entries.slice(known)) {
    const applied = apply(session, command, { at, actor });
    if (!applied.ok) break;
    session = applied.session;
    for (const outcome of applied.outcomes) {
      if (outcome.type in ENGINE_EVENTS && 'competitor' in outcome) events.push({ type: ENGINE_EVENTS[outcome.type]!, competitorId: outcome.competitor });
    }
  }
  // The engine reports a won leg; a won set shows in the competitor's sets.
  for (const { id, setsWon } of session.state.competitors) {
    if (setsWon > base.session.state.competitors.find((c) => c.id === id)!.setsWon) events.push({ type: 'SET_WON', competitorId: id });
  }
  return events;
}

// A committed change, as the contract's SessionUpdate with the session after the commit and the change's events.
export async function publishChange(
  client: pg.PoolClient,
  before: StoredSession,
  change: { commandId: string; revision: number; next: NextState; acceptedInput?: AcceptedInput; corrected?: Corrected },
  now: string,
) {
  const { next, acceptedInput, corrected } = change;
  const events: Event[] = [
    ...(before.status === 'PREPARING' && next.status === 'ACTIVE' ? [{ type: 'SESSION_STARTED' }] : []),
    ...(corrected ? [{ type: 'INPUT_CORRECTED', relatedInputId: corrected.inputId, ...(acceptedInput ? { inputId: acceptedInput.inputId } : {}) }] : []),
    ...(acceptedInput && !corrected ? [{ type: 'INPUT_ACCEPTED', inputId: acceptedInput.inputId }] : []),
    ...engineEvents(before.engineRecord, next.engineRecord),
    ...(next.status === 'COMPLETED' && before.status !== 'COMPLETED' ? [{ type: 'SESSION_COMPLETED' }] : []),
    ...(next.status === 'TERMINATED' && before.status !== 'TERMINATED' ? [{ type: 'SESSION_TERMINATED' }] : []),
  ];
  const after = (await sessionStore(client).load(before.gameId))!;
  const update = {
    session: sessionView(after, now),
    events: events.map((event) => ({ eventId: randomUUID(), gameId: before.gameId, revision: change.revision, commandId: change.commandId, occurredAt: now, ...event })),
    ...(acceptedInput ? { inputId: acceptedInput.inputId } : {}),
  };
  await insert(client, before.gameId, 'STATE_CHANGED', change.revision, randomUUID(), update);
}
