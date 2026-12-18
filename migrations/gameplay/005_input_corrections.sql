-- Corrections (BE-35): the engine log entries each accepted input made, so a correction can name them, and whether
-- the input was later replaced or voided, and by which command. A corrected input is never deleted.
ALTER TABLE gameplay.inputs
  ADD COLUMN entry_seqs integer[] NOT NULL DEFAULT '{}',
  ADD COLUMN corrected text CHECK (corrected IN ('REPLACED', 'VOIDED')),
  ADD COLUMN corrected_by text;
