-- Gameplay's sessions (BE-15, BE-16): one row per game, changed only against the revision it was read at (BE-17).
CREATE TABLE gameplay.sessions (
  game_id text PRIMARY KEY,
  owner_user_id text NOT NULL,
  game_code text NOT NULL,
  rules_version text NOT NULL,
  configuration jsonb NOT NULL,
  status text NOT NULL,
  engine_record jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
