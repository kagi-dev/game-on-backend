// Recovery (BE-24, BE-31), run by the worker process every 2 seconds: a game with a command RECORDED for more than
// a second is dispatched again (a send at admission failed), and a pending command past its deadline is expired
// (its message never arrived), and a bot whose visit expired is admitted again (BE-09). A failure in one game does
// not stop the others.
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { inTransaction, recordCommand } from './admission.ts';
import { botDue } from './bot.ts';
import { dispatch, type Send } from './dispatch.ts';
import { sessionStore } from './store.ts';
import { expire } from './outcome.ts';

const log = (what: string) => (failure: unknown) => console.error(`recovery: ${what}: ${(failure as Error).message}`);

// Active games with no pending command whose last bot visit for the current revision (the moment that made the bot
// due) expired, with the number of attempts for that moment; all games, or the ones given.
const STUCK = `
  SELECT s.game_id, (SELECT count(*) FROM gameplay.commands c WHERE c.game_id = s.game_id AND c.kind = 'BOT_VISIT' AND c.base_revision = s.revision) AS attempts
  FROM gameplay.sessions s
  WHERE s.status = 'ACTIVE' AND ($1::text[] IS NULL OR s.game_id = ANY($1))
    AND NOT EXISTS (SELECT 1 FROM gameplay.commands p WHERE p.game_id = s.game_id AND p.status = 'PENDING')
    AND (SELECT c.status FROM gameplay.commands c WHERE c.game_id = s.game_id AND c.kind = 'BOT_VISIT' AND c.base_revision = s.revision
         ORDER BY c.dispatch_position DESC LIMIT 1) = 'EXPIRED'`;

// Admits the bot's visit for the same moment again, bot-<revision>-<attempt>, if the engine still says it is due;
// under the session lock, so two recovery passes never admit two attempts. The handler reuses the stored darts.
async function admitAgain(db: pg.Pool, gameId: string, deadlineMs: number): Promise<boolean> {
  return inTransaction(db, async (client) => {
    await client.query('SELECT 1 FROM gameplay.sessions WHERE game_id = $1 FOR UPDATE', [gameId]);
    const stuck = (await client.query<{ attempts: string }>(STUCK, [[gameId]])).rows[0];
    const session = stuck && (await sessionStore(client).load(gameId));
    const context = session && botDue(session, new Date().toISOString());
    if (!session || !context) return false;
    const command = { gameId, commandId: `bot-${session.revision}-${Number(stuck.attempts) + 1}`, kind: 'BOT_VISIT', payload: {}, baseRevision: session.revision, context };
    await recordCommand(client, command, deadlineMs);
    return true;
  });
}

// `only` limits a pass to the games given; tests use it so other test files' games in the shared database are left
// alone (WU35c). Without it, as in production, a pass covers every game.
export async function recover(db: pg.Pool, send: Send, deadlineMs = 15000, only?: string[]): Promise<void> {
  const filter = only ?? null;
  const { rows: games } = await db.query<{ game_id: string }>(
    `SELECT DISTINCT game_id FROM gameplay.commands WHERE admission = 'RECORDED' AND admitted_at < now() - interval '1 second' AND ($1::text[] IS NULL OR game_id = ANY($1))`,
    [filter],
  );
  for (const { game_id: gameId } of games) await dispatch(db, send, gameId).catch(log(`dispatch of ${gameId}`));
  const { rows: overdue } = await db.query<{ game_id: string; command_id: string }>(
    `SELECT game_id, command_id FROM gameplay.commands WHERE status = 'PENDING' AND processing_deadline <= clock_timestamp() AND ($1::text[] IS NULL OR game_id = ANY($1))`,
    [filter],
  );
  for (const { game_id: gameId, command_id: commandId } of overdue) await expire(db, gameId, commandId).catch(log(`expiry of ${commandId}`));
  const { rows: stuck } = await db.query<{ game_id: string }>(STUCK, [filter]);
  for (const { game_id: gameId } of stuck) {
    await admitAgain(db, gameId, deadlineMs)
      .then(async (admitted) => void (admitted && (await dispatch(db, send, gameId))))
      .catch(log(`bot visit of ${gameId}`));
  }
}

export function startRecovery(db: pg.Pool, send: Send, everyMs = 2000, deadlineMs = 15000): { stop(): Promise<void> } {
  const pause = new AbortController();
  let stopping = false;
  const loop = (async () => {
    while (!stopping) {
      await recover(db, send, deadlineMs).catch(log('run'));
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
