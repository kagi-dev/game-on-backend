-- Publication records (BE-37, BE-41): every terminal outcome and every committed change of a game, written in the
-- transaction that makes it, numbered per game; and per destination how far it has been delivered. No foreign key to
-- the session: an outcome is published also for a command whose session is gone (BE-31, NOT_FOUND).
CREATE TABLE gameplay.publications (
  game_id text NOT NULL,
  seq bigint NOT NULL,
  event_id text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('COMMAND_OUTCOME', 'STATE_CHANGED')),
  revision bigint,
  payload jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, seq)
);
CREATE TABLE gameplay.publication_progress (
  destination text NOT NULL,
  game_id text NOT NULL,
  last_seq bigint NOT NULL,
  PRIMARY KEY (destination, game_id)
);
