-- Client access's creation records (BE-07): one per caller and Idempotency-Key, with the fingerprint of the body
-- and the game id fixed at the first request, so a retry always creates the same game.
CREATE TABLE access.creations (
  user_id text NOT NULL,
  creation_key text NOT NULL,
  fingerprint text NOT NULL,
  game_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, creation_key)
);
