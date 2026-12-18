-- The darts of a generated bot visit (BE-09, BE-28), stored before the visit is applied, so a delivery after a
-- crash applies the same darts and the dartbot is never asked twice for one command.
CREATE TABLE gameplay.generated (
  game_id text NOT NULL,
  command_id text NOT NULL,
  darts jsonb NOT NULL,
  sampled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, command_id),
  FOREIGN KEY (game_id, command_id) REFERENCES gameplay.commands (game_id, command_id)
);
