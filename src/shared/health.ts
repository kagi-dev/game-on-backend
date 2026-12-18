// Liveness and readiness of a process for the hosting platform, outside /api/v1 (BE-01).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { pgSsl, type Config } from './config.ts';
import { rootDir } from './paths.ts';

const PROBE_TIMEOUT_MS = 2000;
export const backendVersion: string = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')).version;

// Each process passes the versions it answers on /livez: at least the backend's, and Gameplay also the engine's and the dartbot's.
export function registerHealth(app: FastifyInstance, config: Config, versions: { version: string } & Record<string, string>): void {
  const sqs = new SQSClient({ region: config.awsRegion, endpoint: config.awsEndpointUrl, maxAttempts: 1 });
  app.addHook('onClose', async () => sqs.destroy());

  const probes: Record<string, () => Promise<unknown>> = {
    database: async () => {
      const client = new pg.Client({ connectionString: config.databaseUrl, ssl: pgSsl(config.pgSslMode), connectionTimeoutMillis: PROBE_TIMEOUT_MS });
      try {
        await client.connect();
        await client.query('SELECT 1');
      } finally {
        await client.end().catch(() => {});
      }
    },
    queue: () =>
      sqs.send(new GetQueueAttributesCommand({ QueueUrl: config.gameplayQueueUrl, AttributeNames: ['QueueArn'] }), {
        abortSignal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      }),
  };

  app.get('/livez', async () => ({ status: 'ok', ...versions }));
  app.get('/readyz', async (_request, reply) => {
    const names = Object.keys(probes);
    const results = await Promise.allSettled(names.map((name) => probes[name]!()));
    const failed = names.filter((_, index) => results[index]!.status === 'rejected');
    if (failed.length > 0) return reply.code(503).send({ status: 'unavailable', failed });
    return { status: 'ready' };
  });
}
