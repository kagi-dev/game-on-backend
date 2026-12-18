import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/shared/config.ts';

const ENV = {
  DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  AWS_REGION: 'eu-central-1',
  GAMEPLAY_QUEUE_URL: 'http://127.0.0.1:1/queue/none.fifo',
  OBJECTS_BUCKET: 'none',
};

test('BE-31 the processing deadline defaults to 15 seconds and follows COMMAND_DEADLINE_MS', () => {
  assert.equal(loadConfig(ENV).commandDeadlineMs, 15000);
  assert.equal(loadConfig({ ...ENV, COMMAND_DEADLINE_MS: '2500' }).commandDeadlineMs, 2500);
  for (const wrong of ['0', '-5', 'soon', '1.5']) {
    assert.throws(() => loadConfig({ ...ENV, COMMAND_DEADLINE_MS: wrong }), /COMMAND_DEADLINE_MS/, wrong);
  }
});
