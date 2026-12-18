import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StoredCommand } from '../src/gameplay/admission.ts';
import { lifecycleHandler } from '../src/gameplay/lifecycle.ts';
import type { StoredSession } from '../src/gameplay/store.ts';
import { validateResponse } from '../src/shared/contract.ts';

const ports = { now: () => '2026-11-23T12:00:00.000Z', newId: () => 'id-1' };
const session: StoredSession = {
  gameId: 'game-1',
  ownerUserId: 'user-1',
  gameCode: 'X01',
  rulesVersion: '2',
  configuration: { game: 'X01', configuration: {}, participantMode: 'INDIVIDUAL', inputMethod: 'MANUAL', competitors: [{ id: 'c-1', ready: true, members: [{ type: 'SELF', id: 'm-1' }] }] },
  status: 'PREPARING',
  engineRecord: null,
  revision: 0,
  createdAt: '2026-11-23T11:00:00.000Z',
  updatedAt: '2026-11-23T11:00:00.000Z',
};

test('BE-33 CONFIGURE is not supported in release 1', async () => {
  const payload = { commandId: 'cmd-1', baseRevision: 0, action: 'CONFIGURE', game: 'X01', configuration: { startScore: 301, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } } };
  const command: StoredCommand = { gameId: 'game-1', commandId: 'cmd-1', kind: 'SESSION_COMMAND', payload, baseRevision: 0, context: {}, status: 'PENDING' };
  const answer = await lifecycleHandler(ports)(command, session);
  assert.ok('error' in answer, JSON.stringify(answer));
  assert.equal(answer.error.code, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(validateResponse('createSession', 400, answer.error), { ok: true });
});
