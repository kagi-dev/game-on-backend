#!/bin/sh
# Creates the gameplay FIFO queue and the object bucket with its prefixes, as in gameon-infra (BE-19).
set -eu
awslocal sqs create-queue --queue-name gameon-local-commands.fifo --attributes '{
  "FifoQueue": "true",
  "ContentBasedDeduplication": "false",
  "DeduplicationScope": "messageGroup",
  "FifoThroughputLimit": "perMessageGroupId",
  "VisibilityTimeout": "10",
  "ReceiveMessageWaitTimeSeconds": "20"
}'
awslocal s3 mb s3://gameon-local-objects
for prefix in archives exports media models; do
  awslocal s3api put-object --bucket gameon-local-objects --key "$prefix/"
done
