// The Client access process: liveness and readiness outside /api/v1 (BE-01), and the client operations on /api/v1:
// the bearer token through the identity port (BE-05), the call routed to the owning service (architecture A1),
// and every answer checked against the contract before it is sent on (BE-02).
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import pg from 'pg';
import { loadConfig, pgSsl, type Config } from '../shared/config.ts';
import { validateParameter, validateRequest, validateResponse } from '../shared/contract.ts';
import { backendVersion, registerHealth } from '../shared/health.ts';
import type { Identity } from '../shared/identity.ts';
import { findCreation, recordCreation } from './creations.ts';
import { cursorOf, lastOf, pageAfter, placeOf, receive } from './feed.ts';
import { devIdentity } from './dev-identity.ts';

const FORWARD_TIMEOUT_MS = 2000;

function identityFor(config: Config): Identity {
  if (config.identityMode === 'dev') return devIdentity(config.devTokens);
  throw new Error(`IDENTITY_MODE must be dev, not ${config.identityMode ?? 'missing'}`);
}

const error = (reply: FastifyReply, status: number, code: string, message: string, retryable = false) =>
  reply.code(status).send({ code, message, retryable });

// What the process gives the server: Client access's own database pool (schema access).
export interface AccessDeps {
  db: pg.Pool;
}

export function buildServer(config: Config, { db }: AccessDeps): FastifyInstance {
  const identity = identityFor(config);
  const gameplay = config.gameplayInternalUrl;
  if (!gameplay) throw new Error('missing environment variable GAMEPLAY_INTERNAL_URL');
  const app = Fastify();
  registerHealth(app, config, { version: backendVersion });

  // A request Fastify cannot read (a body that is not JSON, another content type) answers 400, and a failure of Client
  // access itself, its own database included, 503: both as the contract says, never a bare 500 (BE-02).
  app.setErrorHandler((failure: { statusCode?: number; message: string }, request, reply) => {
    if ((failure.statusCode ?? 500) < 500) return error(reply, 400, 'INVALID_REQUEST', failure.message);
    request.log.error(failure);
    return error(reply, 503, 'DEPENDENCY_UNAVAILABLE', 'A service this request needs is not available.', true);
  });

  // Every /api/v1 operation needs a bearer token that the identity adapter resolves to a user, kept per request.
  const users = new WeakMap<FastifyRequest, string>();
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    if (!request.url.startsWith('/api/v1/')) return;
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const user = token ? await identity.resolve(token) : null;
    if (!user) return error(reply, 401, 'UNAUTHENTICATED', 'A valid bearer token is required.');
    users.set(request, user.userId);
  });

  // Gameplay's answer, or nothing when it is unreachable, timed out or not JSON. The caller goes along, so Gameplay
  // shows a session only to its own user (BE-13).
  async function ask(path: string, post?: unknown, user?: string): Promise<{ status: number; body: unknown } | null> {
    try {
      const headers: Record<string, string> = user ? { 'x-gameon-user': user } : {};
      const init = post === undefined ? { headers } : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(post) };
      const answer = await fetch(`${gameplay}${path}`, { ...init, signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS) });
      return { status: answer.status, body: await answer.json() };
    } catch {
      return null;
    }
  }

  // Gameplay's answer goes on unchanged when the contract allows it; otherwise, or when Gameplay is out of reach, 503.
  function relay(operationId: string, answer: { status: number; body: unknown } | null, reply: FastifyReply) {
    if (answer && validateResponse(operationId, answer.status, answer.body).ok) return reply.code(answer.status).send(answer.body);
    return error(reply, 503, 'DEPENDENCY_UNAVAILABLE', 'Gameplay is not available.', true);
  }
  const forward = async (operationId: string, path: string, reply: FastifyReply, post?: unknown, user?: string) => relay(operationId, await ask(path, post, user), reply);
  const sessionPath = (sessionId: string) => `/internal/sessions/${encodeURIComponent(sessionId)}`;

  app.get('/api/v1/games', (_request, reply) => forward('listGames', '/internal/games', reply));
  app.get<{ Params: { gameCode: string } }>('/api/v1/games/:gameCode', (request, reply) => {
    const { gameCode } = request.params;
    const valid = validateParameter('getGameDefinition', 'gameCode', gameCode);
    if (!valid.ok) return error(reply, 400, 'INVALID_REQUEST', `gameCode ${valid.errors.join('; ')}`);
    return forward('getGameDefinition', `/internal/games/${encodeURIComponent(gameCode)}`, reply);
  });

  // createSession (BE-07): idempotent on the caller and the Idempotency-Key; the record is made before Gameplay is
  // asked, so a retry after a lost answer or an unreachable Gameplay creates the same game.
  app.post('/api/v1/sessions', async (request, reply) => {
    const key = request.headers['idempotency-key'];
    const validKey = validateParameter('createSession', 'Idempotency-Key', key);
    if (!validKey.ok) return error(reply, 400, 'INVALID_REQUEST', `Idempotency-Key ${validKey.errors.join('; ')}`);
    const validBody = validateRequest('createSession', request.body);
    if (!validBody.ok) return error(reply, 400, 'INVALID_REQUEST', validBody.errors.join('; '));
    const userId = users.get(request)!;
    const recorded = await recordCreation(db, userId, key as string, request.body);
    if (recorded.result === 'conflict') return error(reply, 409, 'IDENTITY_CONFLICT', 'This Idempotency-Key was used before with another body.');
    return forward('createSession', '/internal/sessions', reply, { gameId: recorded.gameId, ownerUserId: userId, setup: request.body });
  });

  // resolveSessionCreation (BE-07): the session created under the caller's key, or CREATION_UNKNOWN when there is
  // none, also when the key is known but Gameplay holds no session for it (it refused the setup).
  app.get<{ Params: { creationId: string } }>('/api/v1/session-creations/:creationId', async (request, reply) => {
    const unknown = () => error(reply, 404, 'CREATION_UNKNOWN', 'No session was created under this key.');
    const gameId = await findCreation(db, users.get(request)!, request.params.creationId);
    if (!gameId) return unknown();
    const answer = await ask(sessionPath(gameId), undefined, users.get(request));
    return answer?.status === 404 ? unknown() : relay('resolveSessionCreation', answer, reply);
  });

  // getSession, listSessions, submitSessionCommand and getCommandStatus (BE-11, BE-33, BE-31), each for the caller.
  app.get<{ Params: { sessionId: string } }>('/api/v1/sessions/:sessionId', (request, reply) =>
    forward('getSession', sessionPath(request.params.sessionId), reply, undefined, users.get(request)));

  app.get<{ Querystring: Record<string, string> }>('/api/v1/sessions', (request, reply) => {
    const query = new URLSearchParams();
    for (const name of ['cursor', 'limit', 'game', 'status']) {
      const value = request.query[name];
      if (value === undefined) continue;
      const valid = validateParameter('listSessions', name, name === 'limit' ? Number(value) : value);
      if (!valid.ok) return error(reply, 400, 'INVALID_REQUEST', `${name} ${valid.errors.join('; ')}`);
      query.set(name, value);
    }
    return forward('listSessions', `/internal/sessions?${query}`, reply, undefined, users.get(request));
  });

  // Command ids starting with bot- belong to the commands Gameplay generates (BE-08, WU32b).
  const reserved = (body: unknown) => String((body as { commandId?: unknown }).commandId).startsWith('bot-');
  const RESERVED = 'Command ids starting with bot- are reserved for commands the backend generates.';

  app.post<{ Params: { sessionId: string } }>('/api/v1/sessions/:sessionId/commands', (request, reply) => {
    const valid = validateRequest('submitSessionCommand', request.body);
    if (!valid.ok) return error(reply, 400, 'INVALID_REQUEST', valid.errors.join('; '));
    if (reserved(request.body)) return error(reply, 400, 'INVALID_REQUEST', RESERVED);
    const body = request.body as { commandId: string; baseRevision: number };
    const command = { commandId: body.commandId, kind: 'SESSION_COMMAND', payload: body, baseRevision: body.baseRevision, context: {} };
    return forward('submitSessionCommand', `${sessionPath(request.params.sessionId)}/commands`, reply, command, users.get(request));
  });

  // submitInput (BE-23, BE-02): the InputCommand against the contract, then Gameplay's admission as an INPUT.
  app.post<{ Params: { sessionId: string } }>('/api/v1/sessions/:sessionId/inputs', (request, reply) => {
    const valid = validateRequest('submitInput', request.body);
    if (!valid.ok) return error(reply, 400, 'INVALID_REQUEST', valid.errors.join('; '));
    if (reserved(request.body)) return error(reply, 400, 'INVALID_REQUEST', RESERVED);
    const body = request.body as { commandId: string; baseRevision: number; context: unknown; input: unknown };
    const command = { commandId: body.commandId, kind: 'INPUT', payload: body.input, baseRevision: body.baseRevision, context: body.context };
    return forward('submitInput', `${sessionPath(request.params.sessionId)}/commands`, reply, command, users.get(request));
  });

  // correctInput (BE-35): the Correction against the contract, then Gameplay's admission as a CORRECTION.
  app.post<{ Params: { sessionId: string } }>('/api/v1/sessions/:sessionId/corrections', (request, reply) => {
    const valid = validateRequest('correctInput', request.body);
    if (!valid.ok) return error(reply, 400, 'INVALID_REQUEST', valid.errors.join('; '));
    if (reserved(request.body)) return error(reply, 400, 'INVALID_REQUEST', RESERVED);
    const body = request.body as { commandId: string; baseRevision: number; inputId: string; replacement: unknown };
    const command = { commandId: body.commandId, kind: 'CORRECTION', payload: { inputId: body.inputId, replacement: body.replacement }, baseRevision: body.baseRevision, context: {} };
    return forward('correctInput', `${sessionPath(request.params.sessionId)}/commands`, reply, command, users.get(request));
  });

  // The publisher's records (BE-37, BE-41): an internal route, outside /api/v1. It answers the feed entry of every
  // record; a record already there adds nothing and answers its existing entry.
  app.post<{ Params: { gameId: string }; Body: { records: Parameters<typeof receive>[2] } }>('/internal/feed/:gameId', async (request) => ({
    entries: await receive(db, request.params.gameId, request.body.records),
  }));

  // getSessionUpdates (BE-37, BE-13): the caller must see the session through Gameplay. Without a cursor, the last
  // cursor is taken before the session is read, and one SNAPSHOT answers; with one, what came after it.
  app.get<{ Params: { sessionId: string }; Querystring: Record<string, string> }>('/api/v1/sessions/:sessionId/updates', async (request, reply) => {
    const { after, limit = '50' } = request.query;
    for (const [name, value] of [['after', after], ['limit', Number(limit)]] as const) {
      if (value === undefined) continue;
      const valid = validateParameter('getSessionUpdates', name, value);
      if (!valid.ok) return error(reply, 400, 'INVALID_REQUEST', `${name} ${valid.errors.join('; ')}`);
    }
    const gameId = request.params.sessionId;
    const last = await lastOf(db, gameId);
    const session = await ask(sessionPath(gameId), undefined, users.get(request));
    if (session?.status !== 200) return relay('getSessionUpdates', session, reply);
    // Every page goes out only when it holds to the contract; feed content that does not is answered as unavailable.
    const answer = (body: unknown) => relay('getSessionUpdates', { status: 200, body }, reply);
    if (after === undefined) {
      const cursor = cursorOf(gameId, last);
      return answer({ items: [{ type: 'SNAPSHOT', eventId: randomUUID(), cursor, session: session.body }], nextCursor: cursor });
    }
    const place = await placeOf(db, gameId, after);
    if (place === null) return answer({ items: [{ type: 'RESYNC_REQUIRED', gameId, reason: 'CURSOR_EXPIRED' }], nextCursor: null });
    return answer(await pageAfter(db, gameId, place, after, Number(limit)));
  });

  app.get<{ Params: { sessionId: string; commandId: string } }>('/api/v1/sessions/:sessionId/commands/:commandId', (request, reply) =>
    forward('getCommandStatus', `${sessionPath(request.params.sessionId)}/commands/${encodeURIComponent(request.params.commandId)}`, reply, undefined, users.get(request)));
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = loadConfig(process.env);
    const db = new pg.Pool({ connectionString: config.databaseUrl, ssl: pgSsl(config.pgSslMode) });
    const app = buildServer(config, { db });
    app.addHook('onClose', () => db.end());
    const address = await app.listen({ host: '0.0.0.0', port: config.port });
    console.log(`access listening on ${address}`);
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void app.close());
  } catch (failure) {
    console.error(`access does not start: ${(failure as Error).message}`);
    process.exit(1);
  }
}
