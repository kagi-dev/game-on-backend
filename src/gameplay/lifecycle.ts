// Preparation and lifecycle commands (BE-33): the contract's SessionCommand as a SESSION_COMMAND through the queue and
// the worker. Preparation changes the stored setup; START makes the engine session with the play order and, under
// manual input, the chosen first thrower; LEAVE and ABORT end the session and discard an engine session.
import { apply, createEngineSession, exportLog, rebuildFromExport, type LogExport } from './engine.ts';
import type { Ports } from './ports.ts';
import { checkScope, engineHeader, withId, type SetupWithIds } from './sessions.ts';
import type { StoredSession } from './store.ts';
import type { Handler, HandlerAnswer } from './worker.ts';

const reject = (code: string, message: string): HandlerAnswer => ({ error: { code, message, retryable: false } });
const PREPARATION = ['ADD_PARTICIPANT', 'REMOVE_PARTICIPANT', 'SET_READY', 'SET_PLAY_ORDER', 'SET_FIRST_THROWER'];

// A preparation action on the setup: the next setup, or the refusal.
function prepare(setup: SetupWithIds, command: Record<string, any>, ports: Ports): SetupWithIds | HandlerAnswer {
  const { competitors } = setup;
  const known = (id: unknown) => competitors.find((competitor) => competitor.id === id);
  switch (command.action) {
    case 'ADD_PARTICIPANT': {
      if (competitors.length >= 4) return reject('UNSUPPORTED_CAPABILITY', 'A session has at most four competitors.');
      if (command.competitor?.members?.length !== 1) return reject('UNSUPPORTED_CAPABILITY', 'A competitor has exactly one member in this release.');
      const next = { ...setup, competitors: [...competitors, withId(command.competitor, ports)] };
      const outside = checkScope(next);
      return outside ? { error: outside } : next;
    }
    case 'REMOVE_PARTICIPANT': {
      if (!known(command.competitorId)) return reject('INVALID_REQUEST', `Competitor ${command.competitorId} is not in this session.`);
      if (competitors.length === 1) return reject('INVALID_REQUEST', 'At least one competitor stays.');
      const firstThrower = setup.firstThrower?.competitorId === command.competitorId ? undefined : setup.firstThrower;
      return { ...setup, firstThrower, competitors: competitors.filter((competitor) => competitor.id !== command.competitorId) };
    }
    case 'SET_READY': {
      if (!known(command.competitorId)) return reject('INVALID_REQUEST', `Competitor ${command.competitorId} is not in this session.`);
      return { ...setup, competitors: competitors.map((competitor) => (competitor.id === command.competitorId ? { ...competitor, ready: command.ready === true } : competitor)) };
    }
    case 'SET_PLAY_ORDER': {
      const order: unknown[] = command.competitorIds ?? [];
      if (order.length !== competitors.length || !competitors.every((competitor) => order.includes(competitor.id))) {
        return reject('INVALID_REQUEST', 'The play order names every competitor exactly once.');
      }
      return { ...setup, competitors: order.map((id) => known(id)!) };
    }
    default: {
      // SET_FIRST_THROWER: under manual input only, a member of that competitor.
      if (setup.inputMethod !== 'MANUAL') return reject('INVALID_GAME_INPUT', 'Under autoscoring the bull-off decides who starts.');
      const competitor = known(command.competitorId);
      if (!competitor?.members.some((member) => member.id === command.throwerId)) return reject('INVALID_REQUEST', 'The first thrower is a member of that competitor.');
      return { ...setup, firstThrower: { competitorId: command.competitorId, throwerId: command.throwerId } };
    }
  }
}

function start(session: StoredSession, setup: SetupWithIds, ports: Ports): HandlerAnswer {
  if (session.status !== 'PREPARING') return reject('INVALID_GAME_INPUT', 'START is only possible in preparation.');
  if (setup.competitors.some((competitor) => !competitor.ready)) return reject('MISSING_INFORMATION', 'Every competitor must be ready.');
  const manual = setup.inputMethod === 'MANUAL';
  if (manual && !setup.firstThrower) return reject('MISSING_INFORMATION', 'Under manual input the players choose who starts first.');
  const made = createEngineSession(engineHeader(session.gameId, session.ownerUserId, setup, ports.now(), setup.firstThrower?.competitorId));
  if (!made.ok) return reject('INVALID_REQUEST', `The engine refuses this session: ${made.reason.message}`);
  return { next: { status: 'ACTIVE', engineRecord: exportLog(made.session) } };
}

function end(session: StoredSession, ports: Ports): HandlerAnswer {
  if (session.status !== 'PREPARING' && session.status !== 'ACTIVE') return reject('INVALID_GAME_INPUT', `The session is already ${session.status}.`);
  if (!session.engineRecord) return { next: { status: 'TERMINATED', engineRecord: null } };
  // An engine record that cannot be rebuilt or discarded is a fault: thrown, so the message comes back.
  const rebuilt = rebuildFromExport(session.engineRecord as LogExport);
  if (!rebuilt.ok) throw new Error(`engine record of ${session.gameId}: ${rebuilt.reason.message}`);
  const discarded = apply(rebuilt.session, { type: 'discard' }, { at: ports.now(), actor: session.ownerUserId });
  if (!discarded.ok) throw new Error(`discard of ${session.gameId}: ${discarded.reason.message}`);
  return { next: { status: 'TERMINATED', engineRecord: exportLog(discarded.session) } };
}

export function lifecycleHandler(ports: Ports): Handler {
  return async (command, session) => {
    const payload = command.payload as Record<string, any>;
    const setup = session.configuration as SetupWithIds;
    if (payload.action === 'CONFIGURE') return reject('UNSUPPORTED_CAPABILITY', 'The configuration cannot change in this release.');
    if (PREPARATION.includes(payload.action)) {
      if (session.status !== 'PREPARING') return reject('INVALID_GAME_INPUT', `${payload.action} is only possible in preparation.`);
      const next = prepare(setup, payload, ports);
      return 'error' in next ? next : { next: { status: 'PREPARING', engineRecord: null, configuration: next } };
    }
    if (payload.action === 'START') return start(session, setup, ports);
    if (payload.action === 'LEAVE' || payload.action === 'ABORT') return end(session, ports);
    return reject('INVALID_REQUEST', `Unknown action ${payload.action}.`);
  };
}
