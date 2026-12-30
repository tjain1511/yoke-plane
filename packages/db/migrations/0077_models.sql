-- What a session chooses for its next turns. Null: the default that the settings give at that time.
ALTER TABLE sessions
  ADD COLUMN model text CHECK (length(model) <= 128),
  ADD COLUMN reasoning_effort text CHECK (length(reasoning_effort) <= 32);

-- What a turn was started with, everything considered. Null: the harness decided. `reported_model` is
-- what the harness says it used, which is the exact name behind an alias or a default.
ALTER TABLE turns
  ADD COLUMN model text CHECK (length(model) <= 128),
  ADD COLUMN reasoning_effort text CHECK (length(reasoning_effort) <= 32),
  ADD COLUMN reported_model text CHECK (length(reported_model) <= 200);
