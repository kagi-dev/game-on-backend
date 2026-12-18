import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';
import { loadConfig } from '../../src/shared/config.ts';
import './local-env.ts';

const config = loadConfig(process.env);
const aws = { region: config.awsRegion, endpoint: config.awsEndpointUrl };

// Each probe returns what it found, or the error as text, so a missing environment fails on the assert below.
async function serverVersion(): Promise<string> {
  const client = new pg.Client({ connectionString: config.databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    return (await client.query<{ server_version: string }>('SHOW server_version')).rows[0]!.server_version;
  } catch (error) {
    return String(error);
  } finally {
    await client.end().catch(() => {});
  }
}

async function queueAttributes(): Promise<Record<string, string>> {
  const sqs = new SQSClient(aws);
  try {
    const result = await sqs.send(new GetQueueAttributesCommand({ QueueUrl: config.gameplayQueueUrl, AttributeNames: ['All'] }));
    return result.Attributes ?? {};
  } catch (error) {
    return { error: String(error) };
  } finally {
    sqs.destroy();
  }
}

async function bucketPrefixes(): Promise<string[]> {
  const s3 = new S3Client({ ...aws, forcePathStyle: true });
  try {
    const result = await s3.send(new ListObjectsV2Command({ Bucket: config.objectsBucket, Delimiter: '/' }));
    return (result.CommonPrefixes ?? []).map((prefix) => prefix.Prefix!).sort();
  } catch (error) {
    return [String(error)];
  } finally {
    s3.destroy();
  }
}

test('BE-19 the local environment runs PostgreSQL 17, the gameplay FIFO queue and the object bucket as in the infrastructure', async () => {
  assert.match(await serverVersion(), /^17\./);
  const attributes = await queueAttributes();
  assert.deepEqual(
    {
      FifoQueue: attributes.FifoQueue,
      ContentBasedDeduplication: attributes.ContentBasedDeduplication,
      DeduplicationScope: attributes.DeduplicationScope,
      FifoThroughputLimit: attributes.FifoThroughputLimit,
      VisibilityTimeout: attributes.VisibilityTimeout,
      ReceiveMessageWaitTimeSeconds: attributes.ReceiveMessageWaitTimeSeconds,
    },
    {
      FifoQueue: 'true',
      ContentBasedDeduplication: 'false',
      DeduplicationScope: 'messageGroup',
      FifoThroughputLimit: 'perMessageGroupId',
      VisibilityTimeout: '10',
      ReceiveMessageWaitTimeSeconds: '20',
    },
  );
  assert.deepEqual(await bucketPrefixes(), ['archives/', 'exports/', 'media/', 'models/']);
});
