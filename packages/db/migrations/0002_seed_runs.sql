-- Records which development seeds have been applied. Stays empty outside development.
CREATE TABLE seed_runs (
  name       text        PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
