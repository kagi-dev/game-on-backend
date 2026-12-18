import { randomUUID } from 'node:crypto';
import { CreateQueueCommand, DeleteQueueCommand, GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';

// A FIFO queue of its own for one test file in LocalStack, with the infrastructure's attributes; deleted afterwards.
export async function testQueue(name: string, visibilitySeconds = 10): Promise<{ sqs: SQSClient; queueUrl: string; remove(): Promise<void>; counts(): Promise<{ visible: number; inFlight: number }> }> {
  const sqs = new SQSClient({ region: process.env.AWS_REGION, endpoint: process.env.AWS_ENDPOINT_URL });
  const { QueueUrl } = await sqs.send(
    new CreateQueueCommand({
      QueueName: `gameon-test-${name}-${randomUUID().slice(0, 8)}.fifo`,
      Attributes: {
        FifoQueue: 'true',
        ContentBasedDeduplication: 'false',
        DeduplicationScope: 'messageGroup',
        FifoThroughputLimit: 'perMessageGroupId',
        VisibilityTimeout: String(visibilitySeconds),
      },
    }),
  );
  const queueUrl = QueueUrl!;
  return {
    sqs,
    queueUrl,
    remove: async () => {
      await sqs.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
      sqs.destroy();
    },
    counts: async () => {
      const { Attributes = {} } = await sqs.send(
        new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'] }),
      );
      return { visible: Number(Attributes.ApproximateNumberOfMessages), inFlight: Number(Attributes.ApproximateNumberOfMessagesNotVisible) };
    },
  };
}
