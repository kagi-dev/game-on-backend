-- Commands as admitted (BE-31, BE-08): identity per game, payload fingerprint, original context, a processing
-- deadline on the database clock, the game's dispatch order (BE-24), and exactly one terminal outcome (BE-17).
CREATE TABLE gameplay.commands (
  game_id text NOT NULL REFERENCES gameplay.sessions (game_id),
  command_id text NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  fingerprint text NOT NULL,
  base_revision bigint NOT NULL,
  context jsonb NOT NULL,
  processing_deadline timestamptz NOT NULL,
  dispatch_position bigint NOT NULL,
  admission text NOT NULL CHECK (admission IN ('RECORDED', 'QUEUED')),
  status text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED')),
  outcome jsonb,
  admitted_at timestamptz NOT NULL,
  resolved_at timestamptz,
  PRIMARY KEY (game_id, command_id),
  UNIQUE (game_id, dispatch_position)
);
