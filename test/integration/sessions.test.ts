import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { parse } from 'yaml';
import { RULES_VERSION } from '../../src/gameplay/engine.ts';
import { buildServer } from '../../src/gameplay/server.ts';
import { loadConfig, servicePasswords } from '../../src/shared/config.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';

// Two Gameplay instances, each with its own pool.
const pools = [new pg.Pool({ connectionString: roleUrl('gameplay') }), new pg.Pool({ connectionString: roleUrl('gameplay') })];
const [one, two] = pools.map((db) => buildServer(loadConfig(process.env), { db, send: async () => {} }));

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  const client = await pools[0]!.connect();
  await migrate(client, 'gameplay').finally(() => client.release());
});
after(async () => {
  await Promise.all([one!.close(), two!.close()]);
  await Promise.all(pools.map((pool) => pool.end()));
});

const contract = parse(readFileSync(new URL('../../api/v1/openapi.yaml', import.meta.url), 'utf8'));
const X01_EXAMPLE = contract.paths['/sessions'].post.requestBody.content['application/json'].examples.X01.value;

async function create(app: typeof one, setup: unknown, ownerUserId = 'user-1', gameId = `wu28-${randomUUID()}`) {
  const answer = await app!.inject({ method: 'POST', url: '/internal/sessions', payload: { gameId, ownerUserId, setup } });
  return { gameId, status: answer.statusCode, body: answer.json() };
}

const stored = async (gameId: string) => Number((await pools[0]!.query('SELECT count(*) FROM gameplay.sessions WHERE game_id = $1', [gameId])).rows[0].count);

test('BE-07 Gameplay creates the X01 example in preparation, valid against the contract', async () => {
  const { gameId, status, body } = await create(one, X01_EXAMPLE);
  assert.equal(status, 201, JSON.stringify(body));
  assert.deepEqual(validateResponse('createSession', 201, body), { ok: true });
  assert.deepEqual(
    { id: body.id, status: body.status, phase: body.phase, revision: body.revision, rulesVersion: body.rulesVersion, currentTurn: body.currentTurn, state: body.state, requiredInformation: body.requiredInformation },
    { id: gameId, status: 'PREPARING', phase: 'PREPARATION', revision: 0, rulesVersion: String(RULES_VERSION), currentTurn: null, state: null, requiredInformation: [{ code: 'STARTING_THROWER', inputIds: [], blocking: true }] },
  );
  assert.deepEqual({ game: body.game, configuration: body.configuration, inputMethod: body.inputMethod }, { game: 'X01', configuration: X01_EXAMPLE.configuration, inputMethod: 'MANUAL' });
  assert.equal(body.competitors.length, 1);
  // Ready from creation in release 1 (WU29).
  assert.equal(body.competitors[0].ready, true);
  assert.equal(typeof body.competitors[0].id, 'string');
  assert.deepEqual([...body.availableActions].sort(), ['ABORT', 'ADD_PARTICIPANT', 'REMOVE_PARTICIPANT', 'SET_FIRST_THROWER', 'SET_PLAY_ORDER', 'SET_READY']);
});

test('BE-07 every competitor and member gets its own id, in the order given', async () => {
  const members = [{ type: 'SELF' }, { type: 'GUEST', name: 'Ann' }, { type: 'DARTBOT', level: 7 }];
  const { status, body } = await create(one, { ...X01_EXAMPLE, competitors: members.map((member) => ({ members: [member] })) });
  assert.equal(status, 201, JSON.stringify(body));
  assert.deepEqual(validateResponse('createSession', 201, body), { ok: true });
  assert.deepEqual(body.competitors.map((competitor: { members: { id: string }[] }) => competitor.members.map(({ id: _, ...member }) => member)), members.map((member) => [member]));
  const ids = body.competitors.flatMap((competitor: { id: string; members: { id: string }[] }) => [competitor.id, ...competitor.members.map((member) => member.id)]);
  assert.equal(ids.length, 6);
  assert.equal(new Set(ids).size, 6);
});

test('BE-07 creating the same game again returns the stored session, another owner is a conflict', async () => {
  const first = await create(one, X01_EXAMPLE);
  assert.equal(first.status, 201);
  const again = await create(two, X01_EXAMPLE, 'user-1', first.gameId);
  assert.deepEqual([again.status, again.body], [201, first.body]);
  const other = await create(two, X01_EXAMPLE, 'user-2', first.gameId);
  assert.deepEqual([other.status, other.body.code], [409, 'IDENTITY_CONFLICT']);
  assert.deepEqual(validateResponse('createSession', 409, other.body), { ok: true });
  assert.equal(await stored(first.gameId), 1);
});

test('BE-16 a created session is read through another instance, an unknown one is NOT_FOUND', async () => {
  const created = await create(one, X01_EXAMPLE);
  const read = await two!.inject({ method: 'GET', url: `/internal/sessions/${created.gameId}` });
  assert.deepEqual([read.statusCode, read.json()], [200, created.body]);
  assert.deepEqual(validateResponse('getSession', 200, read.json()), { ok: true });
  const unknown = await two!.inject({ method: 'GET', url: `/internal/sessions/wu28-${randomUUID()}` });
  assert.deepEqual([unknown.statusCode, unknown.json().code], [404, 'NOT_FOUND']);
  assert.deepEqual(validateResponse('getSession', 404, unknown.json()), { ok: true });

  // Refusals through the route store nothing either.
  for (const [setup, code] of [[{ ...X01_EXAMPLE, game: 'CRICKET' }, 'UNSUPPORTED_CAPABILITY'], [{ ...X01_EXAMPLE, competitors: [{ members: [{ type: 'DARTBOT', level: 3 }] }] }, 'INVALID_REQUEST']] as const) {
    const refused = await create(one, setup);
    assert.deepEqual([refused.status, refused.body.code], [400, code]);
    assert.deepEqual(validateResponse('createSession', 400, refused.body), { ok: true });
    assert.equal(await stored(refused.gameId), 0);
  }
});
