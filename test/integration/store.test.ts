import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { sessionStore, type SessionRecord } from '../../src/gameplay/store.ts';
import { servicePasswords } from '../../src/shared/config.ts';
import { initDatabase } from '../../src/shared/db-init.ts';
import { migrate } from '../../src/shared/migrate.ts';
import { roleUrl } from './local-env.ts';

// Two pools with Gameplay's own role stand for two Gameplay instances.
const pools = [new pg.Pool({ connectionString: roleUrl('gameplay') }), new pg.Pool({ connectionString: roleUrl('gameplay') })];
const stores = pools.map(sessionStore);
// The stored fields without the creation and change times, which the database sets.
const withoutTimes = (store: ReturnType<typeof sessionStore>) => ({
  ...store,
  load: async (gameId: string) => {
    const session = await store.load(gameId);
    if (!session) return session;
    const { createdAt: _, updatedAt: __, ...fields } = session;
    return fields;
  },
});
const [one, two] = stores.map(withoutTimes);

before(async () => {
  const admin = new pg.Client({ connectionString: process.env.DB_ADMIN_URL });
  await admin.connect();
  await initDatabase(admin, servicePasswords(process.env)).finally(() => admin.end());
  const client = await pools[0]!.connect();
  await migrate(client, 'gameplay').finally(() => client.release());
});
after(() => Promise.all(pools.map((pool) => pool.end())));

const session = (): SessionRecord => ({
  gameId: `wu25-${randomUUID()}`,
  ownerUserId: 'user-1',
  gameCode: 'X01',
  rulesVersion: '2',
  configuration: { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 3 } },
  status: 'ACTIVE',
  engineRecord: { header: { sessionId: 'engine-1' }, entries: [] },
});

test('BE-16 a session stored through one pool is loaded through another with its revision', async () => {
  const stored = session();
  assert.deepEqual(await one!.create(stored), { status: 'created', revision: 0 });
  assert.deepEqual(await two!.load(stored.gameId), { ...stored, revision: 0 });
  assert.deepEqual(await two!.create({ ...stored, status: 'COMPLETED' }), { status: 'exists' });
  assert.deepEqual(await one!.load(stored.gameId), { ...stored, revision: 0 });
  assert.equal(await one!.load(`wu25-${randomUUID()}`), null);
});

test('BE-17 a commit against an older revision changes nothing, and of two commits on one revision exactly one wins', async () => {
  const stored = session();
  await one!.create(stored);
  const first = { status: 'ACTIVE', engineRecord: { entries: ['visit 1'] } };
  assert.deepEqual(await one!.commit(stored.gameId, 0, first), { status: 'committed', revision: 1 });
  assert.deepEqual(await two!.load(stored.gameId), { ...stored, ...first, revision: 1 });

  assert.deepEqual(await two!.commit(stored.gameId, 0, { status: 'COMPLETED', engineRecord: { entries: ['stale'] } }), { status: 'conflict' });
  assert.deepEqual(await one!.load(stored.gameId), { ...stored, ...first, revision: 1 });

  const nexts = [{ status: 'ACTIVE', engineRecord: { entries: ['from one'] } }, { status: 'ACTIVE', engineRecord: { entries: ['from two'] } }];
  const results = await Promise.all([one!.commit(stored.gameId, 1, nexts[0]!), two!.commit(stored.gameId, 1, nexts[1]!)]);
  assert.deepEqual(results.map((result) => result.status).sort(), ['committed', 'conflict']);
  const winner = nexts[results.findIndex((result) => result.status === 'committed')]!;
  assert.deepEqual(await one!.load(stored.gameId), { ...stored, ...winner, revision: 2 });
});
