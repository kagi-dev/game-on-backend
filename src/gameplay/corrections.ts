// Corrections (BE-35): the handler for the command kind CORRECTION. One accepted human input is replaced or voided
// through the engine's own correction commands, so the engine recalculates every later visit and replays the bot's
// recorded darts unchanged. The corrected input is marked in gameplay.inputs, never deleted.
import type pg from 'pg';
import { apply, exportLog, rebuildFromExport, type LogExport } from './engine.ts';
import { applyDart, applyTurn, missingAttempts, newSeqs, reject, visitFacts, type Dart, type Refusal, type Session, type VisitScore } from './inputs.ts';
import type { Ports } from './ports.ts';
import type { Handler } from './worker.ts';

type Input = { type: string; darts?: Dart[] } & Partial<VisitScore>;
type Stored = { input: Input; entry_seqs: number[]; corrected: string | null; kind: string };
const COUNTED = ['dart', 'visit', 'botVisit'];

// The darts of a darts-form input: a turn's darts, or one single dart.
const dartsOf = (input: Input): Dart[] | null => (input.type === 'MANUAL_TURN' ? input.darts! : input.type === 'BOARD_HIT' || input.type === 'BOUNCE_OUT' ? [input as Dart] : null);
const bedOf = (dart: Dart) => (dart.type === 'BOARD_HIT' ? dart.bed : 'MISS');

// The darts entries of the input are the last that count in the match (a bot's visit counts too).
function isLast(engine: Session, seqs: number[]): boolean {
  const counting = engine.entries.filter((entry) => COUNTED.includes(entry.command.type) && !engine.voided.some((v) => v.seq === entry.seq));
  return seqs.length > 0 && counting.slice(-seqs.length).map((entry) => entry.seq).join() === seqs.join();
}

// The engine commands that replace or void the input, and a replacement to apply after them as new darts. A full
// score is corrected or voided as one visit. [proposal] In a match entered per dart the engine takes back only the
// last dart and corrects other darts one at a time (product owner, 23 November 2026): a turn or dart is replaced dart
// for dart, and only the last input of the match is voided, or replaced by another number of darts, by undo.
function commandsFor(engine: Session, original: Stored, replacement: Input | null): { commands: object[]; then?: Input } | Refusal {
  const seqs = original.entry_seqs;
  if (original.input.type === 'VISIT_SCORE') {
    if (replacement === null) return { commands: [{ type: 'voidVisit', target: seqs[0] }] };
    if (replacement.type !== 'VISIT_SCORE') return reject('INVALID_GAME_INPUT', 'A full score is replaced by a full score.');
    return missingAttempts(replacement as VisitScore) ?? { commands: [{ type: 'correctVisit', target: seqs[0], ...visitFacts(replacement as VisitScore) }] };
  }
  const darts = replacement && dartsOf(replacement);
  if (replacement && !darts) return reject('INVALID_GAME_INPUT', 'Darts are replaced by darts.');
  if (darts && darts.length === seqs.length) return { commands: seqs.map((target, i) => ({ type: 'correctDart', target, bed: bedOf(darts[i]!) })) };
  if (!isLast(engine, seqs)) {
    return reject('INVALID_GAME_INPUT', replacement ? `An earlier input is replaced by ${seqs.length} dart(s); only the last input can change its number of darts.` : 'Only the last input of the match can be voided; an earlier turn can be replaced.');
  }
  return { commands: seqs.map(() => ({ type: 'undo' })), ...(replacement ? { then: replacement } : {}) };
}

export function correctionHandler(db: pg.Pool, ports: Ports): Handler {
  return async (command, stored) => {
    // The base revision is an exact precondition (the contract's Correction).
    if (command.baseRevision !== stored.revision) return reject('REVISION_CONFLICT', `The session is at revision ${stored.revision}, not ${command.baseRevision}.`);
    const { inputId, replacement } = command.payload as { inputId: string; replacement: Input | null };
    const { rows } = await db.query<Stored>(
      'SELECT i.input, i.entry_seqs, i.corrected, c.kind FROM gameplay.inputs i JOIN gameplay.commands c USING (game_id, command_id) WHERE i.game_id = $1 AND i.input_id = $2',
      [stored.gameId, inputId],
    );
    const original = rows[0];
    if (!original) return reject('INVALID_REQUEST', `Input ${inputId} is not an accepted input of this session.`);
    if (original.kind === 'BOT_VISIT') return reject('INVALID_GAME_INPUT', "The dartbot's visits cannot be corrected.");
    if (original.corrected) return reject('INVALID_GAME_INPUT', `Input ${inputId} was ${original.corrected.toLowerCase()} already.`);

    const rebuilt = rebuildFromExport(stored.engineRecord as LogExport);
    if (!rebuilt.ok) throw new Error(`engine record of ${stored.gameId}: ${rebuilt.reason.message}`);
    const commands = commandsFor(rebuilt.session, original, replacement);
    if ('error' in commands) return commands;
    const at = { at: ports.now(), actor: stored.ownerUserId };
    let engine = rebuilt.session;
    for (const correction of commands.commands) {
      const applied = apply(engine, correction as never, at);
      if (!applied.ok) return reject('INVALID_GAME_INPUT', applied.reason.message);
      engine = applied.session;
    }
    let entrySeqs = original.entry_seqs;
    if (commands.then) {
      const from = engine.entries.length;
      const next = commands.then.type === 'MANUAL_TURN' ? applyTurn(engine, commands.then.darts!, at) : applyDart(engine, commands.then as Dart, at);
      if ('error' in next) return next;
      [engine, entrySeqs] = [next, newSeqs(next, from)];
    }
    return {
      next: { status: engine.state.status === 'completed' ? 'COMPLETED' : 'ACTIVE', engineRecord: exportLog(engine) },
      ...(replacement ? { acceptedInput: { inputId: ports.newId(), input: replacement, entrySeqs } } : {}),
      corrected: { inputId, as: replacement ? 'REPLACED' : 'VOIDED' },
    };
  };
}
