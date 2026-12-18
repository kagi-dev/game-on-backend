-- The update feed (BE-37): Gameplay's publication records per game, in Gameplay's per-game order, each once.
CREATE TABLE access.feed (
  game_id text NOT NULL,
  seq bigint NOT NULL,
  event_id text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('COMMAND_OUTCOME', 'STATE_CHANGED')),
  revision bigint,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, seq)
);
