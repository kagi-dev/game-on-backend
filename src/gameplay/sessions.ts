// Sessions in preparation (BE-07, BE-42): a setup within release 1's scope is checked once by the engine, gets ids
// for its competitors and members, and is stored in preparation. The engine session itself is made at START (WU29),
// because the engine has no preparation phase. sessionView gives the contract's Session.
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type pg from 'pg';
import { getGameDefinition } from './catalogue.ts';
import { BOT_LEVELS, RULES_VERSION, createEngineSession, engineStatus, rebuildFromExport, type LogExport, type MatchState, type SessionHeaderInput } from './engine.ts';
import type { Ports } from './ports.ts';
import { sessionStore, type StoredSession } from './store.ts';

export type Refusal = { code: string; message: string; retryable: false };
type MemberSetup = { type: string; name?: string; level?: number; participantRef?: string };
type CompetitorSetup = { name?: string; members: MemberSetup[] };
export type SessionSetup = {
  game: string;
  configuration: Record<string, any>;
  participantMode: string;
  inputMethod: string;
  competitors: CompetitorSetup[];
};
type Member = MemberSetup & { id: string };
export type Competitor = { id: string; name?: string; ready: boolean; members: Member[] };
// The stored setup: competitors with ids, in play order, and under manual input the first thrower once it is set.
export type SetupWithIds = Omit<SessionSetup, 'competitors'> & { competitors: Competitor[]; firstThrower?: { competitorId: string; throwerId: string } };
export type Creation = { result: 'created' | 'existing'; session: StoredSession } | { result: 'conflict' } | { result: 'refused'; error: Refusal };

const refuse = (code: string, message: string): Refusal => ({ code, message, retryable: false });
const unsupported = (message: string) => refuse('UNSUPPORTED_CAPABILITY', message);

const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
const x01Configuration = ajv.compile(getGameDefinition('X01')!.configurationSchema as object);
const botLevels = new Set(BOT_LEVELS.map((level) => level.index));

// What release 1 supports (BE-42): X01, one member per competitor, no remote member, at most one dartbot of a level
// the dartbot has, and a configuration the X01 definition accepts.
export function checkScope(setup: SessionSetup): Refusal | null {
  if (setup.game !== 'X01') return unsupported(`Game ${setup.game} is not available in this release.`);
  if (setup.participantMode !== 'INDIVIDUAL') return unsupported(`Participant mode ${setup.participantMode} is not available in this release.`);
  const members = setup.competitors.flatMap((competitor) => competitor.members);
  if (members.some((member) => member.type === 'REMOTE')) return unsupported('Remote participants are not available in this release.');
  const bots = members.filter((member) => member.type === 'DARTBOT');
  if (bots.length > 1) return unsupported('A session has at most one dartbot.');
  if (bots.some((bot) => !botLevels.has(bot.level!))) return unsupported(`The dartbot has levels ${Math.min(...botLevels)} to ${Math.max(...botLevels)}.`);
  if (!x01Configuration(setup.configuration)) return unsupported('The configuration is outside the X01 definition.');
  return null;
}

// The engine's header, for the check at creation and the engine session at START; under manual input the starter
// is given, under autoscoring the bull-off decides.
export function engineHeader(gameId: string, ownerUserId: string, setup: SetupWithIds, createdAt: string, starter = setup.competitors[0]!.id): SessionHeaderInput {
  const { startScore, inRule, outRule, match } = setup.configuration;
  const manual = setup.inputMethod === 'MANUAL';
  const kind = (member: Member) =>
    member.type === 'GUEST' ? { id: member.id, kind: 'guest' as const, name: member.name! } : member.type === 'DARTBOT' ? { id: member.id, kind: 'dartbot' as const, level: member.level! } : { id: member.id, kind: 'self' as const };
  return {
    sessionId: gameId,
    game: 'X01',
    config: {
      startScore,
      inRule: inRule.toLowerCase(),
      outRule: outRule.toLowerCase(),
      format: match.format === 'SETS' ? { kind: 'sets', setsToWin: match.setsToWin, legsToWinSet: match.legsPerSet } : { kind: 'legs', toWin: match.legsToWin },
    },
    competitors: setup.competitors.map((competitor) => ({ id: competitor.id, members: competitor.members.map(kind) })),
    ...(manual ? { inputMethod: 'manualPerVisit' as const, starter } : { inputMethod: 'autoscoring' as const, autoscoringSource: 'camera' as const, calibration: 'calibrated' as const }),
    owner: ownerUserId,
    seed: gameId,
    createdAt,
  };
}

export async function createSession(db: pg.Pool, { gameId, ownerUserId, setup }: { gameId: string; ownerUserId: string; setup: SessionSetup }, ports: Ports): Promise<Creation> {
  const outside = checkScope(setup);
  if (outside) return { result: 'refused', error: outside };
  // Every competitor is ready from creation in release 1: all play on one device (WU29).
  const withIds: SetupWithIds = { ...setup, competitors: setup.competitors.map((competitor) => withId(competitor, ports)) };
  const checked = createEngineSession(engineHeader(gameId, ownerUserId, withIds, ports.now()));
  if (!checked.ok) return { result: 'refused', error: refuse('INVALID_REQUEST', `The engine refuses this setup: ${checked.reason.message}`) };

  const store = sessionStore(db);
  const created = await store.create({ gameId, ownerUserId, gameCode: 'X01', rulesVersion: String(RULES_VERSION), configuration: withIds, status: 'PREPARING', engineRecord: null });
  const session = (await store.load(gameId))!;
  if (created.status === 'created') return { result: 'created', session };
  return session.ownerUserId === ownerUserId ? { result: 'existing', session } : { result: 'conflict' };
}

export const withId = (competitor: CompetitorSetup, ports: Ports): Competitor => ({
  ...competitor,
  id: ports.newId(),
  ready: true,
  members: competitor.members.map((member) => ({ ...member, id: ports.newId() })),
});

const PREPARATION_ACTIONS = ['ADD_PARTICIPANT', 'REMOVE_PARTICIPANT', 'SET_READY', 'SET_PLAY_ORDER', 'SET_FIRST_THROWER', 'ABORT'];
const PLAY_ACTIONS = ['SUBMIT_INPUT', 'LEAVE', 'ABORT'];
// One board per session in release 1.
const BOARD_ID = 'board-1';

// The contract's X01State from the engine's match state. The leg and set starters are read from the engine's own
// visit records (visit 1 of the leg, and of leg 1 of the set), not worked out here.
function x01State(s: MatchState): Record<string, unknown> {
  const firstVisit = (leg: number) => s.visits.find((visit) => visit.set === s.set && visit.leg === leg && visit.visitIndex === 1)?.competitor;
  const legStarterId = firstVisit(s.leg) ?? (s.visit === 1 ? s.active : null);
  return {
    stateType: 'X01',
    legNumber: s.leg,
    setNumber: s.set,
    legStarterId,
    setStarterId: s.leg === 1 ? legStarterId : (firstVisit(1) ?? null),
    competitors: Object.fromEntries(s.competitors.map(({ id, remaining, opened, legsWon, setsWon }) => [id, { remaining, opened, legsWon, setsWon }])),
  };
}

// The stored session in the contract's Session shape (BE-11, BE-14). Outside preparation the engine record is read at
// now: the engine says whether the match is open, completed, discarded or, 48 hours after its last entry, abandoned.
export function sessionView(stored: StoredSession, now: string): Record<string, unknown> {
  const setup = stored.configuration as SetupWithIds;
  const base = {
    id: stored.gameId,
    revision: stored.revision,
    rulesVersion: stored.rulesVersion,
    game: setup.game,
    configuration: setup.configuration,
    participantMode: setup.participantMode,
    competitors: setup.competitors,
    inputMethod: setup.inputMethod,
    requiredInformation: [] as unknown[],
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
  if (stored.status === 'PREPARING') {
    // START once every competitor is ready and, under manual input, a first thrower is set (WU29b).
    const canStart = setup.competitors.every((competitor) => competitor.ready) && (setup.inputMethod !== 'MANUAL' || Boolean(setup.firstThrower));
    return {
      ...base,
      status: 'PREPARING',
      phase: 'PREPARATION',
      currentTurn: null,
      state: null,
      availableActions: [...PREPARATION_ACTIONS.filter((action) => action !== 'SET_FIRST_THROWER' || setup.inputMethod === 'MANUAL'), ...(canStart ? ['START'] : [])],
      // Under manual input the players choose who starts; until then START waits for it (WU29).
      requiredInformation: setup.inputMethod === 'MANUAL' && !setup.firstThrower ? [{ code: 'STARTING_THROWER', inputIds: [], blocking: true }] : [],
    };
  }
  const rebuilt = stored.engineRecord ? rebuildFromExport(stored.engineRecord as LogExport) : null;
  const engine = rebuilt?.ok ? rebuilt.session : null;
  const ended = { currentTurn: null, availableActions: [] };
  const match = engine?.state;
  const at = engine ? engineStatus(engine, now) : 'discarded';
  if (stored.status === 'TERMINATED' || at === 'abandoned' || at === 'discarded') {
    return { ...base, ...ended, status: 'TERMINATED', phase: 'COMPLETE', state: match ? x01State(match) : null };
  }
  if (at === 'completed') return { ...base, ...ended, status: 'COMPLETED', phase: 'COMPLETE', state: x01State(match!) };
  if (match!.bullOff && !match!.bullOff.done) {
    // An ACTIVE session always has a state: in the bull-off the X01 state at the start, its starters still null.
    return { ...base, status: 'ACTIVE', phase: 'BULL_OFF', currentTurn: null, state: x01State(match!), availableActions: PLAY_ACTIONS };
  }
  const thrower = setup.competitors.find((competitor) => competitor.id === match!.active)?.members[0]?.id ?? null;
  return {
    ...base,
    status: 'ACTIVE',
    phase: 'PLAY',
    currentTurn: {
      context: { competitorId: match!.active, throwerId: thrower, boardId: BOARD_ID, turnId: `s${match!.set}-l${match!.leg}-v${match!.visit}` },
      dartsThrown: 3 - match!.dartsInHand,
      dartsRemaining: match!.dartsInHand,
    },
    state: x01State(match!),
    // CORRECT_INPUT once a human dart or visit still counts (BE-11, BE-35).
    availableActions: engine!.entries.some(({ seq, command }) => (command.type === 'dart' || command.type === 'visit') && !engine!.voided.some((v) => v.seq === seq))
      ? [...PLAY_ACTIONS, 'CORRECT_INPUT']
      : PLAY_ACTIONS,
  };
}

// The names in a list come from the backend, never from the app (BE-11, product owner 23 November 2026): a guest by
// its member name, the dartbot as in the design, and the user as "You" [proposal] until the player profile with the
// nickname exists (BE-43, OP-7). A name the app sent for the competitor is not used.
const nameOf = (member: Member) => (member.type === 'GUEST' ? member.name! : member.type === 'DARTBOT' ? `Dartbot lvl ${member.level}` : 'You');

// The contract's SessionSummary (BE-11), with the status the full view shows at now.
export function sessionSummary(stored: StoredSession, now: string): Record<string, unknown> {
  const setup = stored.configuration as SetupWithIds;
  const status = sessionView(stored, now).status as string;
  const engine = stored.engineRecord as LogExport | null;
  const ended = status === 'COMPLETED' || status === 'TERMINATED';
  return {
    id: stored.gameId,
    game: setup.game,
    participantMode: setup.participantMode,
    competitorNames: setup.competitors.map((competitor) => nameOf(competitor.members[0]!)),
    status,
    startedAt: engine?.header.createdAt ?? null,
    endedAt: ended ? (engine?.entries.at(-1)?.at ?? stored.updatedAt) : null,
  };
}
