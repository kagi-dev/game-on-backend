import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StoredCommand } from '../src/gameplay/admission.ts';
import { apply, exportLog, rebuildFromExport, type LogExport } from '../src/gameplay/engine.ts';
import { lifecycleHandler } from '../src/gameplay/lifecycle.ts';
import { sessionView, type SetupWithIds } from '../src/gameplay/sessions.ts';
import type { StoredSession } from '../src/gameplay/store.ts';
import { validateResponse } from '../src/shared/contract.ts';

const NOW = '2026-11-23T12:00:00.000Z';
const ports = { now: () => NOW, newId: () => 'unused' };
const SELF = { id: 'c-self', ready: true, members: [{ type: 'SELF', id: 'm-self' }] };
const BOT = { id: 'c-bot', ready: true, members: [{ type: 'DARTBOT', level: 5, id: 'm-bot' }] };
const GUEST = { id: 'c-guest', ready: true, members: [{ type: 'GUEST', name: 'Ann', id: 'm-guest' }] };

function prepared(setup: Partial<SetupWithIds>): StoredSession {
  const configuration = { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 3 } };
  return {
    gameId: 'game-1',
    ownerUserId: 'user-1',
    gameCode: 'X01',
    rulesVersion: '2',
    configuration: { game: 'X01', configuration, participantMode: 'INDIVIDUAL', inputMethod: 'MANUAL', competitors: [SELF, BOT], ...setup },
    status: 'PREPARING',
    engineRecord: null,
    revision: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

// The session after one lifecycle action through the WU29 handler.
async function after(session: StoredSession, payload: Record<string, unknown>): Promise<StoredSession> {
  const command: StoredCommand = { gameId: session.gameId, commandId: 'cmd', kind: 'SESSION_COMMAND', payload, baseRevision: session.revision, context: {}, status: 'PENDING' };
  const answer = await lifecycleHandler(ports)(command, session);
  assert.ok('next' in answer, JSON.stringify(answer));
  return { ...session, ...answer.next, configuration: answer.next.configuration ?? session.configuration, revision: session.revision + 1 };
}

// A visit committed directly on the engine record, as the input units will do through the worker.
function withVisit(session: StoredSession, visit: Record<string, unknown>, at = '2026-11-23T12:01:00.000Z'): StoredSession {
  const rebuilt = rebuildFromExport(session.engineRecord as LogExport);
  assert.ok(rebuilt.ok);
  const applied = apply(rebuilt.session, { type: 'visit', ...visit } as never, { at, actor: session.ownerUserId });
  assert.ok(applied.ok, JSON.stringify(applied));
  return { ...session, engineRecord: exportLog(applied.session), revision: session.revision + 1 };
}

const valid = (view: unknown) => assert.deepEqual(validateResponse('getSession', 200, view), { ok: true }, JSON.stringify(view));
const started = async (setup: Partial<SetupWithIds> = { firstThrower: { competitorId: 'c-self', throwerId: 'm-self' } }) => after(prepared(setup), { action: 'START' });

test('BE-11 a session in play shows the turn, the context and the X01 state', async () => {
  const view = sessionView(await started(), NOW) as Record<string, any>;
  valid(view);
  assert.deepEqual([view.status, view.phase], ['ACTIVE', 'PLAY']);
  assert.deepEqual(view.currentTurn, { context: { competitorId: 'c-self', throwerId: 'm-self', boardId: 'board-1', turnId: 's1-l1-v1' }, dartsThrown: 0, dartsRemaining: 3 });
  assert.deepEqual(view.state, {
    stateType: 'X01',
    legNumber: 1,
    setNumber: 1,
    legStarterId: 'c-self',
    setStarterId: 'c-self',
    competitors: { 'c-self': { remaining: 501, opened: true, legsWon: 0, setsWon: 0 }, 'c-bot': { remaining: 501, opened: true, legsWon: 0, setsWon: 0 } },
  });
  assert.deepEqual([...view.availableActions].sort(), ['ABORT', 'LEAVE', 'SUBMIT_INPUT']);
  assert.deepEqual(view.requiredInformation, []);
});

test('BE-11 the turn and the remaining score follow a committed visit', async () => {
  const before = sessionView(await started(), NOW) as Record<string, any>;
  const view = sessionView(withVisit(await started(), { total: 60 }), NOW) as Record<string, any>;
  valid(view);
  assert.equal(view.currentTurn.context.competitorId, 'c-bot');
  assert.equal(view.currentTurn.context.throwerId, 'm-bot');
  assert.notEqual(view.currentTurn.context.turnId, before.currentTurn.context.turnId);
  assert.equal(view.state.competitors['c-self'].remaining, 441);
  assert.equal(view.state.competitors['c-bot'].remaining, 501);
  assert.equal(view.state.legStarterId, 'c-self');
});

test('BE-14 a completed, an abandoned and an aborted session show their end', async () => {
  const short = { startScore: 40, inRule: 'STRAIGHT', outRule: 'STRAIGHT', match: { format: 'LEGS', legsToWin: 1 } };
  const prep = prepared({ firstThrower: { competitorId: 'c-self', throwerId: 'm-self' } });
  const shortGame = await after({ ...prep, configuration: { ...(prep.configuration as object), configuration: short } }, { action: 'START' });
  const completed = sessionView(withVisit(shortGame, { total: 40, finish: { dartsUsed: 1, dartsAtTarget: 1 } }), NOW) as Record<string, any>;
  valid(completed);
  assert.deepEqual([completed.status, completed.phase, completed.currentTurn, completed.availableActions], ['COMPLETED', 'COMPLETE', null, []]);
  assert.equal(completed.state.competitors['c-self'].legsWon, 1);

  // Nothing happened for 48 hours and a minute after the last entry: the engine calls it abandoned.
  const abandoned = sessionView(await started(), '2026-11-25T12:01:00.000Z') as Record<string, any>;
  valid(abandoned);
  assert.deepEqual([abandoned.status, abandoned.phase, abandoned.currentTurn, abandoned.availableActions], ['TERMINATED', 'COMPLETE', null, []]);
  assert.equal(abandoned.state.competitors['c-self'].remaining, 501);
  const stillOpen = sessionView(await started(), '2026-11-25T11:59:00.000Z') as Record<string, any>;
  assert.equal(stillOpen.status, 'ACTIVE');

  const aborted = sessionView(await after(await started(), { action: 'ABORT' }), NOW) as Record<string, any>;
  valid(aborted);
  assert.deepEqual([aborted.status, aborted.phase, aborted.currentTurn, aborted.availableActions], ['TERMINATED', 'COMPLETE', null, []]);
});

test('BE-11 a session under autoscoring starts in the bull-off', async () => {
  const view = sessionView(await started({ inputMethod: 'AUTOSCORING', competitors: [SELF, GUEST] }), NOW) as Record<string, any>;
  valid(view);
  assert.deepEqual([view.status, view.phase, view.currentTurn], ['ACTIVE', 'BULL_OFF', null]);
  // An ACTIVE session always has a state: in the bull-off the X01 state at the start, without starters yet.
  assert.deepEqual(view.state, {
    stateType: 'X01',
    legNumber: 1,
    setNumber: 1,
    legStarterId: null,
    setStarterId: null,
    competitors: { 'c-self': { remaining: 501, opened: true, legsWon: 0, setsWon: 0 }, 'c-guest': { remaining: 501, opened: true, legsWon: 0, setsWon: 0 } },
  });
});

test('BE-33 START appears in the available actions once the session can start', async () => {
  const actions = (session: StoredSession) => {
    const view = sessionView(session, NOW) as Record<string, any>;
    valid(view);
    return view.availableActions as string[];
  };
  // Manual input: not until the first thrower is set, and not while a competitor is not ready.
  const manual = prepared({});
  assert.ok(!actions(manual).includes('START'));
  const withThrower = await after(manual, { action: 'SET_FIRST_THROWER', competitorId: 'c-bot', throwerId: 'm-bot' });
  assert.ok(actions(withThrower).includes('START'));
  const notReady = await after(withThrower, { action: 'SET_READY', competitorId: 'c-self', ready: false });
  assert.ok(!actions(notReady).includes('START'));
  // Autoscoring: from creation, since every competitor is ready and the bull-off decides who starts.
  assert.ok(actions(prepared({ inputMethod: 'AUTOSCORING', competitors: [SELF, GUEST] })).includes('START'));
});
