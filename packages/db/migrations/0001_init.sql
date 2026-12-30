CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Written by the migration runner, one row per applied file.
CREATE TABLE schema_migrations (
  version    text        PRIMARY KEY,
  checksum   text        NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
