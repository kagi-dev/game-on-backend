import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import { systemPorts } from '../src/gameplay/ports.ts';
import { createSession, type SessionSetup } from '../src/gameplay/sessions.ts';
import { validateResponse } from '../src/shared/contract.ts';

// A stand-in for the database at the storage boundary: it counts every query, so a refusal shows it stored nothing.
function countingDb() {
  const db = { queries: 0, query: async () => (db.queries++, { rows: [], rowCount: 0 }) };
  return db;
}

const X01 = { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 3 } };
const setup = (changes: Partial<SessionSetup> = {}): SessionSetup => ({
  game: 'X01',
  configuration: X01,
  participantMode: 'INDIVIDUAL',
  inputMethod: 'MANUAL',
  competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'GUEST', name: 'Ann' }] }],
  ...changes,
});

async function refusal(changed: SessionSetup) {
  const db = countingDb();
  const created = await createSession(db as unknown as pg.Pool, { gameId: 'game-1', ownerUserId: 'user-1', setup: changed }, systemPorts);
  return { created, queries: db.queries };
}

test('BE-42 a setup outside the supported scope is refused with UNSUPPORTED_CAPABILITY and stores nothing', async () => {
  const outside: [string, SessionSetup][] = [
    ['another game', setup({ game: 'CRICKET', configuration: { variant: 'STANDARD' } })],
    ['named teams', setup({ participantMode: 'NAMED_TEAMS', competitors: [{ name: 'A', members: [{ type: 'SELF' }, { type: 'GUEST', name: 'Bo' }] }, { name: 'B', members: [{ type: 'GUEST', name: 'Cy' }, { type: 'GUEST', name: 'Di' }] }] })],
    ['a remote member', setup({ competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'REMOTE', participantRef: 'friend-1' }] }] })],
    ['two dartbots', setup({ competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'DARTBOT', level: 3 }] }, { members: [{ type: 'DARTBOT', level: 5 }] }] })],
    ['an unknown bot level', setup({ competitors: [{ members: [{ type: 'SELF' }] }, { members: [{ type: 'DARTBOT', level: 20 }] }] })],
    ['a configuration outside the X01 definition', setup({ configuration: { ...X01, startScore: 10000 } })],
  ];
  for (const [what, changed] of outside) {
    const { created, queries } = await refusal(changed);
    assert.equal(created.result, 'refused', what);
    assert.equal(created.result === 'refused' && created.error.code, 'UNSUPPORTED_CAPABILITY', what);
    assert.deepEqual(created.result === 'refused' && validateResponse('createSession', 400, created.error), { ok: true }, what);
    assert.equal(queries, 0, `${what}: nothing stored`);
  }
});

test('BE-07 a setup the engine refuses answers INVALID_REQUEST and stores nothing', async () => {
  // Within the contract and the supported scope, but the engine has no game for a dartbot alone.
  const { created, queries } = await refusal(setup({ competitors: [{ members: [{ type: 'DARTBOT', level: 3 }] }] }));
  assert.equal(created.result, 'refused');
  assert.equal(created.result === 'refused' && created.error.code, 'INVALID_REQUEST');
  assert.match(created.result === 'refused' ? created.error.message : '', /dartbot/i);
  assert.equal(queries, 0);
});
