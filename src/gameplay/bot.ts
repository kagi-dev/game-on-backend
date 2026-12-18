// The dartbot as a generated command (BE-09, BE-28): when the engine says a DARTBOT is to throw, the commit that made
// it due admits a BOT_VISIT (outcome.ts). Its handler samples the bot's darts once, stores them with their landing
// points before anything else, and applies the stored darts as the bot's visit; a delivery after a crash finds them.
import type pg from 'pg';
import { apply, createDartbotPort, exportLog, nextBotRequest, rebuildFromExport, type BotDart, type BotDartMm, type BotHistoryVisit, type BotRequest, type LogExport, type MatchState } from './engine.ts';
import { newSeqs, turnRefusal } from './inputs.ts';
import type { StoredCommand } from './admission.ts';
import type { Ports } from './ports.ts';
import { sessionView } from './sessions.ts';
import type { NextState, StoredSession } from './store.ts';
import type { Handler } from './worker.ts';

// The dartbot as the BOT_VISIT handler asks it: a visit with each dart's landing point, given the bot's history.
export type Dartbot = (options: { history(request: BotRequest): readonly BotHistoryVisit[] }) => { throwVisitWithMm(request: BotRequest): Promise<BotDartMm[]> };

// The bot's context when the engine says a DARTBOT is to throw a visit in this state, otherwise null.
export function botDue(state: StoredSession, now: string): unknown {
  if (state.status !== 'ACTIVE' || !state.engineRecord) return null;
  const rebuilt = rebuildFromExport(state.engineRecord as LogExport);
  if (!rebuilt.ok || nextBotRequest(rebuilt.session)?.kind !== 'visit') return null;
  return (sessionView(state, now) as { currentTurn: { context: unknown } }).currentTurn.context;
}

// The bot's confirmed visits of this match, as the old backend's bot history gave them to the dartbot.
const history = (state: MatchState, competitor: string): BotHistoryVisit[] =>
  state.visits.filter((v) => v.competitor === competitor && v.darts.length).map((v) => ({ remaining: v.darts[0]!.remainingBefore, darts: v.darts.map((d) => d.bed) }));

// The darts stored for this moment (the revision that made the bot due), by this command or an earlier attempt that
// expired (WU32b); without them the dartbot is asked and its darts stored first, in their own statement.
async function throwsOf(db: pg.Pool, { gameId, commandId, baseRevision }: StoredCommand, sample: () => Promise<BotDart[]>): Promise<BotDart[]> {
  const stored = async () =>
    (await db.query<{ darts: BotDart[] }>(
      `SELECT g.darts FROM gameplay.generated g JOIN gameplay.commands c USING (game_id, command_id)
       WHERE g.game_id = $1 AND c.kind = 'BOT_VISIT' AND c.base_revision = $2 ORDER BY g.sampled_at LIMIT 1`,
      [gameId, baseRevision],
    )).rows[0]?.darts;
  const known = await stored();
  if (known) return known;
  const darts = await sample();
  await db.query('INSERT INTO gameplay.generated (game_id, command_id, darts) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING', [gameId, commandId, JSON.stringify(darts)]);
  return (await stored())!;
}

// A bot dart in the contract's board-hit form, with its landing point as the impact, next to its target (BE-28).
const recorded = ({ bed, aim, landingMm }: BotDart) => ({
  input: { type: 'BOARD_HIT', bed, ...(landingMm ? { impact: { xMm: landingMm.x, yMm: landingMm.y }, distanceFromBullMm: Math.hypot(landingMm.x, landingMm.y) } : {}) },
  target: aim,
});

export function botHandler(db: pg.Pool, ports: Ports, dartbot: Dartbot = createDartbotPort): Handler {
  return async (command, stored) => {
    const refused = turnRefusal(stored, command.context, ports.now());
    if (refused) return refused;
    const rebuilt = rebuildFromExport(stored.engineRecord as LogExport);
    if (!rebuilt.ok) throw new Error(`engine record of ${stored.gameId}: ${rebuilt.reason.message}`);
    const engine = rebuilt.session;
    const request = nextBotRequest(engine);
    if (request?.kind !== 'visit') return { error: { code: 'STALE_CONTEXT', message: 'The dartbot is not to throw a visit now.', retryable: false } };
    const { competitor } = request.position;
    const darts = await throwsOf(db, command, async () => {
      const thrown = await dartbot({ history: () => history(engine.state, competitor) }).throwVisitWithMm(request);
      // The nerve-biased aimMm is not kept, as in the old backend.
      return thrown.map(({ aimMm: _aimMm, ...dart }) => dart);
    });
    const actor = engine.header.competitors.find((c) => c.id === competitor)!.members[0]!.id;
    const applied = apply(engine, { type: 'botVisit', darts }, { at: ports.now(), actor });
    if (!applied.ok) return { error: { code: 'INVALID_GAME_INPUT', message: applied.reason.message, retryable: false } };
    const next: NextState = { status: applied.session.state.status === 'completed' ? 'COMPLETED' : 'ACTIVE', engineRecord: exportLog(applied.session) };
    return { next, acceptedInput: { inputId: ports.newId(), input: { type: 'BOT_VISIT', darts: darts.map(recorded) }, entrySeqs: newSeqs(applied.session, engine.entries.length) } };
  };
}
