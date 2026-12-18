-- Accepted inputs (BE-17, BE-23): each with its command, the revision it made and the input as the app sent it,
-- written in the transaction that commits it, so corrections (WU33) and history can find it.
CREATE TABLE gameplay.inputs (
  input_id text PRIMARY KEY,
  game_id text NOT NULL,
  command_id text NOT NULL,
  revision bigint NOT NULL,
  input jsonb NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_id, command_id),
  FOREIGN KEY (game_id, command_id) REFERENCES gameplay.commands (game_id, command_id)
);
