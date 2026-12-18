// The command worker as its own process (execution role): `npm run start:gameplay-worker`, with recovery every
// 2 seconds. Handlers: SESSION_COMMAND (WU29), INPUT (WU30), the generated BOT_VISIT (WU32) and CORRECTION (WU33).
// The publisher delivers to Client access (WU35b) when CLIENT_ACCESS_INTERNAL_URL is set.
import { SQSClient } from '@aws-sdk/client-sqs';
import pg from 'pg';
import { loadConfig, pgSsl } from '../shared/config.ts';
import { botHandler } from './bot.ts';
import { correctionHandler } from './corrections.ts';
import { clientAccessDestination } from './destination.ts';
import { sqsSend } from './dispatch.ts';
import { inputHandler } from './inputs.ts';
import { lifecycleHandler } from './lifecycle.ts';
import { systemPorts } from './ports.ts';
import { startPublisher } from './publisher.ts';
import { startRecovery } from './recovery.ts';
import { startWorker } from './worker.ts';

const config = loadConfig(process.env);
const db = new pg.Pool({ connectionString: config.databaseUrl, ssl: pgSsl(config.pgSslMode) });
const sqs = new SQSClient({ region: config.awsRegion, endpoint: config.awsEndpointUrl });
const send = sqsSend(sqs, config.gameplayQueueUrl);
const handlers = { SESSION_COMMAND: lifecycleHandler(systemPorts), INPUT: inputHandler(systemPorts), BOT_VISIT: botHandler(db, systemPorts), CORRECTION: correctionHandler(db, systemPorts) };
const worker = startWorker({ db, sqs, queueUrl: config.gameplayQueueUrl, handlers, send, deadlineMs: config.commandDeadlineMs });
const recovery = startRecovery(db, send, 2000, config.commandDeadlineMs);
const publisher = config.clientAccessInternalUrl ? startPublisher(db, clientAccessDestination(config.clientAccessInternalUrl)) : undefined;
if (!publisher) console.warn('gameplay worker: CLIENT_ACCESS_INTERNAL_URL is not set, so no update reaches Client access; play goes on.');
console.log('gameplay worker receiving');
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    await Promise.all([worker.stop(), recovery.stop(), publisher?.stop()]);
    await db.end();
    sqs.destroy();
  });
}
