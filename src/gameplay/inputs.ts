// Inputs (BE-23, BE-32, BE-29): the handler for the command kind INPUT. A turn counts in the context it was thrown
// in, not in the turn that is current when it arrives; the engine decides score, bust and finish, and the turn is
// applied whole or not at all. The first human input fixes the match's form (per dart or per visit).
import { apply, createEngineSession, exportLog, rebuildFromExport, type LogExport } from './engine.ts';
import type { Ports } from './ports.ts';
import { sessionView } from './sessions.ts';
import type { StoredSession } from './store.ts';
import type { Handler, HandlerAnswer } from './worker.ts';

export type Session = Extract<ReturnType<typeof rebuildFromExport>, { ok: true }>['session'];
export type Dart = { type: 'BOARD_HIT'; bed: string } | { type: 'BOUNCE_OUT' };
export type VisitScore = { total: number; dartsThrown: 1 | 2 | 3; outcome: 'NORMAL' | 'BUST' | 'CHECKOUT'; openingDart?: 1 | 2 | 3 | null; checkoutAttempts?: number };

export type Refusal = Extract<HandlerAnswer, { error: unknown }>;
export const reject = (code: string, message: string): Refusal => ({ error: { code, message, retryable: false } });
const CONTEXT_KEYS = ['competitorId', 'throwerId', 'boardId', 'turnId'] as const;

// A board visit is over when the engine holds no open darts.
const ended = (engine: Session) => engine.state.currentVisit.length === 0;

// The darts of a MANUAL_TURN as the engine's own commands, in order (the translation of the old backend), the later
// ones dropped once a bust or finish ends the visit. Any refusal refuses the whole turn; a turn the engine leaves open
// is refused too.
export function applyTurn(engine: Session, darts: Dart[], at: { at: string; actor: string }): Session | Refusal {
  // Open single darts of this visit are changed through correctInput, not by a new turn (BE-23, WU33).
  if (engine.state.currentVisit.length > 0) return reject('INVALID_GAME_INPUT', 'Single darts of this visit are open; change them through correctInput.');
  let session = engine;
  let thrown = 0;
  for (const dart of darts) {
    if (thrown > 0 && ended(session)) break;
    const applied = applyDart(session, dart, at);
    if ('error' in applied) return applied;
    session = applied;
    thrown++;
  }
  if (!ended(session)) return reject('INVALID_GAME_INPUT', 'A turn has three darts, or fewer only when a bust or a finish ends it.');
  return session;
}

// One dart of the open visit (BE-23): a bounce-out is a dart that scores nothing. The visit stays open until three
// darts, a bust or a finish end it; the engine decides.
export function applyDart(engine: Session, dart: Dart, at: { at: string; actor: string }): Session | Refusal {
  const applied = apply(engine, { type: 'dart', origin: 'manual', bed: dart.type === 'BOARD_HIT' ? (dart.bed as never) : 'MISS' }, at);
  return applied.ok ? applied.session : reject('INVALID_GAME_INPUT', applied.reason.message);
}

// A full score as one engine visit (BE-29, BE-30), as the old backend's VisitTotal: a bust is the engine's bust, a
// checkout gives the engine's finish facts (darts used from dartsThrown, darts at the target from checkoutAttempts).
// A field the rules need but the input lacks is MISSING_INFORMATION; whatever else the engine refuses is
// INVALID_GAME_INPUT with its reason.
export function visitFacts(visit: VisitScore) {
  return {
    total: visit.total,
    ...(visit.outcome === 'BUST' ? { bust: true as const } : {}),
    ...(visit.openingDart ? { openingDart: visit.openingDart } : {}),
    ...(visit.outcome === 'CHECKOUT' ? { finish: { dartsUsed: visit.dartsThrown, dartsAtTarget: visit.checkoutAttempts! } } : {}),
  };
}
export const missingAttempts = (visit: VisitScore) =>
  visit.outcome === 'CHECKOUT' && visit.checkoutAttempts === undefined ? reject('MISSING_INFORMATION', 'A checkout needs the number of darts thrown at the finish (checkoutAttempts).') : null;

function applyVisit(engine: Session, visit: VisitScore, at: { at: string; actor: string }): Session | Refusal {
  const missing = missingAttempts(visit);
  if (missing) return missing;
  const applied = apply(engine, { type: 'visit', ...visitFacts(visit) }, at);
  if (applied.ok) return applied.session;
  const opening = applied.reason.code === 'invalidOpening' && visit.openingDart === undefined;
  return reject(opening ? 'MISSING_INFORMATION' : 'INVALID_GAME_INPUT', applied.reason.message);
}

// The engine log entries a session has after `from`, of the kinds an input brings in (a dart, a visit, a bot's visit).
export const newSeqs = (session: Session, from: number) =>
  session.entries.filter((entry) => entry.seq > from && ['dart', 'visit', 'botVisit'].includes(entry.command.type)).map((entry) => entry.seq);

// A session in play whose current turn the context names, or the refusal. The context decides, not the base
// revision: a turn thrown in another turn than the current one never moves into it.
export function turnRefusal(stored: StoredSession, context: unknown, now: string): Refusal | null {
  const view = sessionView(stored, now) as { status: string; phase: string; currentTurn: { context: Record<string, unknown> } | null };
  if (view.status !== 'ACTIVE' || view.phase !== 'PLAY') return reject('INVALID_GAME_INPUT', `No input is possible in a ${view.status.toLowerCase()} session in ${view.phase.toLowerCase()}.`);
  const sent = context as Record<string, unknown>;
  if (CONTEXT_KEYS.some((key) => sent[key] !== view.currentTurn!.context[key])) return reject('STALE_CONTEXT', 'The input belongs to another turn than the current one.');
  return null;
}

// The first human input fixes the form (BE-29): a match made per visit at START, with no entry yet or only the
// bot's visits, is remade per dart and the bot's visits are applied again, in order.
function perDart(engine: Session): Session | Refusal {
  const { rulesVersion: _, ...header } = engine.header;
  const remade = createEngineSession({ ...header, inputMethod: 'manualPerDart' });
  if (!remade.ok) return reject('INVALID_GAME_INPUT', remade.reason.message);
  let session = remade.session;
  for (const { command, at, actor } of engine.entries) {
    const replayed = apply(session, command, { at, actor });
    if (!replayed.ok) return reject('INVALID_GAME_INPUT', replayed.reason.message);
    session = replayed.session;
  }
  return session;
}

export function inputHandler(ports: Ports): Handler {
  return async (command, stored) => {
    const refused = turnRefusal(stored, command.context, ports.now());
    if (refused) return refused;

    const rebuilt = rebuildFromExport(stored.engineRecord as LogExport);
    if (!rebuilt.ok) throw new Error(`engine record of ${stored.gameId}: ${rebuilt.reason.message}`);
    let engine = rebuilt.session;
    const at = { at: ports.now(), actor: stored.ownerUserId };
    const input = command.payload as { type: string; darts?: Dart[] } & Partial<VisitScore>;
    let next: Session | Refusal;
    if (input.type === 'MANUAL_TURN' || input.type === 'BOARD_HIT' || input.type === 'BOUNCE_OUT') {
      // A turn and a single dart are both the darts form (BE-29).
      if (engine.state.entryMode === 'manualPerVisit' && engine.entries.every((entry) => entry.command.type === 'botVisit')) {
        const remade = perDart(engine);
        if ('error' in remade) return remade;
        engine = remade;
      }
      next = input.type === 'MANUAL_TURN' ? applyTurn(engine, input.darts ?? [], at) : applyDart(engine, input as Dart, at);
    } else if (input.type === 'VISIT_SCORE') {
      // In a match the first input made per dart, the engine refuses the total with its own reason.
      next = applyVisit(engine, input as VisitScore, at);
    } else {
      return reject('UNSUPPORTED_CAPABILITY', `Input ${input.type} is not available yet.`);
    }
    if ('error' in next) return next;
    return {
      next: { status: next.state.status === 'completed' ? 'COMPLETED' : 'ACTIVE', engineRecord: exportLog(next) },
      acceptedInput: { inputId: ports.newId(), input, entrySeqs: newSeqs(next, engine.entries.length) },
    };
  };
}
