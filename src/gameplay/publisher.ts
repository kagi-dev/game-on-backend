// The publisher (BE-41), run in the worker process: per game it sends the publication records after a destination's
// progress, in sequence order, and moves the progress only after the destination confirmed. A failed delivery is
// tried again on the next pass; other games go on, and play is never held up.
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';

export type Publication = { seq: number; eventId: string; kind: string; revision: number | null; payload: unknown };
export type Destination = { name: string; deliver(gameId: string, records: Publication[]): Promise<void> };

const BATCH = 100;

// One pass over the games with records the destination has not had; `only` limits it to one game (tests).
export async function publishPass(db: pg.Pool, destination: Destination, only?: string): Promise<void> {
  const { rows: games } = await db.query<{ game_id: string; after: string }>(
    `SELECT p.game_id, coalesce(g.last_seq, 0) AS after FROM gameplay.publications p
     LEFT JOIN gameplay.publication_progress g ON g.destination = $1 AND g.game_id = p.game_id
     WHERE ($2::text IS NULL OR p.game_id = $2)
     GROUP BY p.game_id, g.last_seq HAVING max(p.seq) > coalesce(g.last_seq, 0)`,
    [destination.name, only ?? null],
  );
  for (const { game_id: gameId, after } of games) {
    const { rows } = await db.query<Publication>(
      `SELECT seq::int, event_id AS "eventId", kind, revision::int, payload FROM gameplay.publications WHERE game_id = $1 AND seq > $2 ORDER BY seq LIMIT ${BATCH}`,
      [gameId, after],
    );
    try {
      await destination.deliver(gameId, rows);
    } catch (failure) {
      console.error(`publisher: ${destination.name} did not take ${gameId}: ${(failure as Error).message}`);
      continue;
    }
    await db.query(
      `INSERT INTO gameplay.publication_progress (destination, game_id, last_seq) VALUES ($1, $2, $3)
       ON CONFLICT (destination, game_id) DO UPDATE SET last_seq = EXCLUDED.last_seq`,
      [destination.name, gameId, rows.at(-1)!.seq],
    );
  }
}

export function startPublisher(db: pg.Pool, destination: Destination, everyMs = 500, only?: string): { stop(): Promise<void> } {
  const pause = new AbortController();
  let stopping = false;
  const loop = (async () => {
    while (!stopping) {
      await publishPass(db, destination, only).catch((failure) => console.error(`publisher: pass failed: ${(failure as Error).message}`));
      await sleep(everyMs, undefined, { signal: pause.signal }).catch(() => {});
    }
  })();
  return {
    async stop() {
      stopping = true;
      pause.abort();
      await loop;
    },
  };
}
