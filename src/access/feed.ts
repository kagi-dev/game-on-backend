// The update feed (BE-37): the publisher's records of a game, kept in Client access's own table in Gameplay's order,
// so every instance serves the same pages. A cursor is opaque to the app and names the game and a place in its feed.
import type pg from 'pg';

type FeedRecord = { seq: number; eventId: string; kind: string; revision: number | null; payload: unknown };

export const cursorOf = (gameId: string, seq: number) => Buffer.from(`${gameId}:${seq}`, 'utf8').toString('base64url');

// The place a cursor names in this game's feed, or null when it is not this game's or lies beyond the feed.
export async function placeOf(db: pg.Pool, gameId: string, cursor: string): Promise<number | null> {
  const [game, seq] = Buffer.from(cursor, 'base64url').toString('utf8').split(':');
  if (game !== gameId || !/^\d+$/.test(seq ?? '')) return null;
  return Number(seq) <= (await lastOf(db, gameId)) ? Number(seq) : null;
}

export async function lastOf(db: pg.Pool, gameId: string): Promise<number> {
  return Number((await db.query('SELECT coalesce(max(seq), 0) AS last FROM access.feed WHERE game_id = $1', [gameId])).rows[0].last);
}

// Each record's feed entry; a record already in the feed (the same event) adds nothing and gives its existing entry.
// Another event at a place already taken is an error, not dropped.
export async function receive(db: pg.Pool, gameId: string, records: FeedRecord[]): Promise<{ eventId: string; cursor: string }[]> {
  const entries = [];
  for (const { seq, eventId, kind, revision, payload } of records) {
    await db.query('INSERT INTO access.feed (game_id, seq, event_id, kind, revision, payload) VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (event_id) DO NOTHING', [
      gameId, seq, eventId, kind, revision, JSON.stringify(payload),
    ]);
    const entry = (await db.query<{ game_id: string; seq: string }>('SELECT game_id, seq FROM access.feed WHERE event_id = $1', [eventId])).rows[0]!;
    entries.push({ eventId, cursor: cursorOf(entry.game_id, Number(entry.seq)) });
  }
  return entries;
}

// The contract's CommandMessage and StateMessage after a place, at most `limit`, and the cursor after the last.
export async function pageAfter(db: pg.Pool, gameId: string, place: number, cursor: string, limit: number) {
  const { rows } = await db.query<FeedRecord>(
    'SELECT seq::int, event_id AS "eventId", kind, revision::int, payload FROM access.feed WHERE game_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
    [gameId, place, limit],
  );
  const items = rows.map(({ seq, eventId, kind, revision, payload }) =>
    kind === 'COMMAND_OUTCOME'
      ? { type: kind, eventId, cursor: cursorOf(gameId, seq), outcome: payload }
      : { type: kind, eventId, cursor: cursorOf(gameId, seq), revision, update: payload },
  );
  return { items, nextCursor: items.at(-1)?.cursor ?? cursor };
}
