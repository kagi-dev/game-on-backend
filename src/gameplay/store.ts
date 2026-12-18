// Gameplay's session store (BE-16, part of BE-17): PostgreSQL is the only source of truth, and a change commits
// only against the revision it read. It works on the client or pool it is given, so a caller can put a commit and
// its own records in one transaction.
import type pg from 'pg';

export interface SessionRecord {
  gameId: string;
  ownerUserId: string;
  gameCode: string;
  rulesVersion: string;
  configuration: unknown;
  status: string;
  engineRecord: unknown;
}
export type StoredSession = SessionRecord & { revision: number; createdAt: string; updatedAt: string };
export type Database = pg.Pool | pg.PoolClient | pg.Client;
// What a commit writes: the status and the engine record, and the setup when it changed (preparation, WU29).
export type NextState = { status: string; engineRecord: unknown; configuration?: unknown };

const COLUMNS = `game_id, owner_user_id, game_code, rules_version, configuration, status, engine_record, revision, created_at, updated_at`;

interface Row {
  game_id: string;
  owner_user_id: string;
  game_code: string;
  rules_version: string;
  configuration: unknown;
  status: string;
  engine_record: unknown;
  revision: string;
  created_at: Date;
  updated_at: Date;
}

function fromRow(row: Row): StoredSession {
  return {
    gameId: row.game_id,
    ownerUserId: row.owner_user_id,
    gameCode: row.game_code,
    rulesVersion: row.rules_version,
    configuration: row.configuration,
    status: row.status,
    engineRecord: row.engine_record,
    revision: Number(row.revision),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function sessionStore(db: Database) {
  return {
    // A new session at revision 0; an existing game id is reported and left as it is.
    async create(session: SessionRecord): Promise<{ status: 'created'; revision: number } | { status: 'exists' }> {
      const { rowCount } = await db.query(
        `INSERT INTO gameplay.sessions (game_id, owner_user_id, game_code, rules_version, configuration, status, engine_record)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb) ON CONFLICT (game_id) DO NOTHING`,
        [session.gameId, session.ownerUserId, session.gameCode, session.rulesVersion, JSON.stringify(session.configuration), session.status, JSON.stringify(session.engineRecord)],
      );
      return rowCount === 1 ? { status: 'created', revision: 0 } : { status: 'exists' };
    },

    async load(gameId: string): Promise<StoredSession | null> {
      const { rows } = await db.query<Row>(`SELECT ${COLUMNS} FROM gameplay.sessions WHERE game_id = $1`, [gameId]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    // An owner's sessions, newest first (BE-11).
    async listByOwner(ownerUserId: string): Promise<StoredSession[]> {
      const { rows } = await db.query<Row>(`SELECT ${COLUMNS} FROM gameplay.sessions WHERE owner_user_id = $1 ORDER BY created_at DESC, game_id DESC`, [ownerUserId]);
      return rows.map(fromRow);
    },

    // The next state, only when the stored revision is still the one the caller read.
    async commit(gameId: string, baseRevision: number, next: NextState): Promise<{ status: 'committed'; revision: number } | { status: 'conflict' }> {
      const { rows } = await db.query<{ revision: string }>(
        `UPDATE gameplay.sessions SET status = $3, engine_record = $4::jsonb, configuration = coalesce($5::jsonb, configuration), revision = revision + 1, updated_at = now()
         WHERE game_id = $1 AND revision = $2 RETURNING revision`,
        [gameId, baseRevision, next.status, JSON.stringify(next.engineRecord), next.configuration === undefined ? null : JSON.stringify(next.configuration)],
      );
      return rows[0] ? { status: 'committed', revision: Number(rows[0].revision) } : { status: 'conflict' };
    },
  };
}
