// The Gameplay process (architecture A1): its interface is internal only, never under /api/v1. One entry for every
// command (BE-31, BE-08): recorded, sent to the queue and waited for up to 500 ms; and the command's status.
import { pathToFileURL } from 'node:url';
import { SQSClient } from '@aws-sdk/client-sqs';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import pg from 'pg';
import { loadConfig, pgSsl, type Config } from '../shared/config.ts';
import { backendVersion, registerHealth } from '../shared/health.ts';
import { admit, type CommandInput } from './admission.ts';
import { getGameDefinition, listGames } from './catalogue.ts';
import { dispatch, sqsSend, type Send } from './dispatch.ts';
import { DARTBOT_VERSION, ENGINE_VERSION } from './engine.ts';
import { awaitOutcome, commandStatus, expire } from './outcome.ts';
import { systemPorts } from './ports.ts';
import { createSession, sessionSummary, sessionView, type SessionSetup } from './sessions.ts';
import { sessionStore } from './store.ts';

// What the process gives the server: its database pool and the send to the gameplay queue.
export interface GameplayDeps {
  db: pg.Pool;
  send: Send;
}

const error = (reply: FastifyReply, status: number, code: string, message: string) => reply.code(status).send({ code, message, retryable: false });

// The command in a request body, or nothing when a field is missing or of the wrong kind.
function commandFrom(gameId: string, body: unknown): CommandInput | null {
  if (!body || typeof body !== 'object') return null;
  const { commandId, kind, payload, baseRevision, context } = body as Record<string, unknown>;
  const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
  if (!text(commandId) || !text(kind) || payload === undefined || !Number.isInteger(baseRevision) || (baseRevision as number) < 0) return null;
  if (!context || typeof context !== 'object') return null;
  return { gameId, commandId, kind, payload, baseRevision: baseRevision as number, context };
}

export function buildServer(config: Config, { db, send }: GameplayDeps): FastifyInstance {
  const app = Fastify();
  registerHealth(app, config, { version: backendVersion, engineVersion: ENGINE_VERSION, dartbotVersion: DARTBOT_VERSION });
  app.get('/internal/games', async () => listGames());
  app.get<{ Params: { gameCode: string } }>('/internal/games/:gameCode', async (request, reply) => {
    const definition = getGameDefinition(request.params.gameCode);
    if (definition) return definition;
    return reply.code(404).send({ code: 'NOT_FOUND', message: `Game ${request.params.gameCode} is not available.`, retryable: false });
  });

  // A session in preparation (BE-07, BE-42); a repeat by the same owner answers the stored session.
  app.post('/internal/sessions', async (request, reply) => {
    const { gameId, ownerUserId, setup } = (request.body ?? {}) as { gameId?: unknown; ownerUserId?: unknown; setup?: SessionSetup };
    if (typeof gameId !== 'string' || !gameId || typeof ownerUserId !== 'string' || !ownerUserId || !Array.isArray(setup?.competitors)) {
      return error(reply, 400, 'INVALID_REQUEST', 'A session needs gameId, ownerUserId and a setup with competitors.');
    }
    const created = await createSession(db, { gameId, ownerUserId, setup }, systemPorts);
    if (created.result === 'refused') return reply.code(400).send(created.error);
    if (created.result === 'conflict') return error(reply, 409, 'IDENTITY_CONFLICT', `Session ${gameId} belongs to another owner.`);
    return reply.code(201).send(sessionView(created.session, systemPorts.now()));
  });

  // Client access names the caller (BE-13): a session of another user does not exist for them. Without the header the
  // caller is internal and sees every session.
  const caller = (request: FastifyRequest) => request.headers['x-gameon-user'] as string | undefined;
  const visible = async (request: FastifyRequest, gameId: string) => {
    const session = await sessionStore(db).load(gameId);
    return session && (!caller(request) || session.ownerUserId === caller(request)) ? session : null;
  };
  const notFound = (reply: FastifyReply, gameId: string) => error(reply, 404, 'NOT_FOUND', `Session ${gameId} does not exist.`);

  app.get<{ Params: { gameId: string } }>('/internal/sessions/:gameId', async (request, reply) => {
    const session = await visible(request, request.params.gameId);
    return session ? sessionView(session, systemPorts.now()) : notFound(reply, request.params.gameId);
  });

  // The caller's sessions, newest first, filtered on game and status as the view shows them, in pages (BE-11).
  app.get<{ Querystring: { cursor?: string; limit?: string; game?: string; status?: string } }>('/internal/sessions', async (request, reply) => {
    const owner = caller(request);
    if (!owner) return error(reply, 400, 'INVALID_REQUEST', 'A list needs the caller.');
    const { cursor, limit = '50', game, status } = request.query;
    const now = systemPorts.now();
    const summaries = (await sessionStore(db).listByOwner(owner))
      .map((session) => ({ key: `${session.createdAt}|${session.gameId}`, summary: sessionSummary(session, now) }))
      .filter(({ summary }) => (!game || summary.game === game) && (!status || summary.status === status));
    const after = cursor ? Buffer.from(cursor, 'base64url').toString('utf8') : null;
    const start = after ? summaries.findIndex(({ key }) => key === after) + 1 : 0;
    const page = summaries.slice(start, start + Number(limit));
    const more = start + page.length < summaries.length;
    return { items: page.map(({ summary }) => summary), nextCursor: more ? Buffer.from(page.at(-1)!.key, 'utf8').toString('base64url') : null };
  });

  app.post<{ Params: { gameId: string } }>('/internal/sessions/:gameId/commands', async (request, reply) => {
    const command = commandFrom(request.params.gameId, request.body);
    if (!command) return error(reply, 400, 'INVALID_REQUEST', 'A command needs commandId, kind, payload, baseRevision and context.');
    if (caller(request) && !(await visible(request, command.gameId))) return notFound(reply, command.gameId);
    const admitted = await admit(db, command, config.commandDeadlineMs);
    if (admitted.result === 'conflict') return error(reply, 409, 'IDENTITY_CONFLICT', `Command ${command.commandId} was sent before with another payload.`);
    if (admitted.result === 'not-found') return error(reply, 404, 'NOT_FOUND', `Session ${command.gameId} does not exist.`);
    if (admitted.status.status === 'PENDING' && admitted.status.admission === 'RECORDED') {
      // A failed send leaves the command RECORDED; recovery sends it again.
      await dispatch(db, send, command.gameId).catch((failure) => request.log.warn(`dispatch of ${command.gameId} failed: ${(failure as Error).message}`));
    }
    const status = (await awaitOutcome(db, command.gameId, command.commandId))!;
    return reply.code(status.status === 'PENDING' ? 202 : 200).send(status);
  });

  app.get<{ Params: { gameId: string; commandId: string } }>('/internal/sessions/:gameId/commands/:commandId', async (request, reply) => {
    const { gameId, commandId } = request.params;
    if (caller(request) && !(await visible(request, gameId))) return notFound(reply, gameId);
    const status = await commandStatus(db, gameId, commandId);
    if (!status) return error(reply, 404, 'COMMAND_UNKNOWN', `Command ${commandId} is not known for session ${gameId}.`);
    // A pending command past its deadline is expired first, so the answer is its outcome.
    return status.status === 'PENDING' ? expire(db, gameId, commandId) : status;
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig(process.env);
  const db = new pg.Pool({ connectionString: config.databaseUrl, ssl: pgSsl(config.pgSslMode) });
  const sqs = new SQSClient({ region: config.awsRegion, endpoint: config.awsEndpointUrl });
  const app = buildServer(config, { db, send: sqsSend(sqs, config.gameplayQueueUrl) });
  app.addHook('onClose', async () => {
    await db.end();
    sqs.destroy();
  });
  const address = await app.listen({ host: '0.0.0.0', port: config.port });
  console.log(`gameplay listening on ${address}`);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void app.close());
}
