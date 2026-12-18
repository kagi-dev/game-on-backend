// Client access's creation records (BE-07): createSession is idempotent on the caller and the Idempotency-Key.
// The game id is fixed at the first request, so a retry after a lost answer or an unreachable Gameplay always
// creates the same game; the same key with another body is a conflict.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { fingerprintOf } from '../shared/fingerprint.ts';

export type Recorded = { result: 'new' | 'known'; gameId: string } | { result: 'conflict' };

export async function recordCreation(db: pg.Pool, userId: string, key: string, body: unknown): Promise<Recorded> {
  const print = fingerprintOf(body);
  // One statement: a new key is inserted, a known one returns its row unchanged.
  const { rows } = await db.query<{ game_id: string; fingerprint: string; inserted: boolean }>(
    `INSERT INTO access.creations (user_id, creation_key, fingerprint, game_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, creation_key) DO UPDATE SET user_id = access.creations.user_id
     RETURNING game_id, fingerprint, (xmax = 0) AS inserted`,
    [userId, key, print, randomUUID()],
  );
  const row = rows[0]!;
  if (row.fingerprint !== print) return { result: 'conflict' };
  return { result: row.inserted ? 'new' : 'known', gameId: row.game_id };
}

export async function findCreation(db: pg.Pool, userId: string, key: string): Promise<string | null> {
  const { rows } = await db.query<{ game_id: string }>('SELECT game_id FROM access.creations WHERE user_id = $1 AND creation_key = $2', [userId, key]);
  return rows[0]?.game_id ?? null;
}
