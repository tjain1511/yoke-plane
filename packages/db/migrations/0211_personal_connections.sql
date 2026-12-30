-- Connections of one member (ADR 0042). Only sessions of that member get anything from them.
ALTER TABLE secret_sources
  -- Null: administrators set it up.
  ADD COLUMN owner_user_id uuid REFERENCES users,
  ADD CONSTRAINT secret_sources_personal
    CHECK (owner_user_id IS NULL OR (project_id IS NULL AND kind NOT IN ('vault', 'vpn_wireguard')));

DROP INDEX secret_sources_name;
CREATE UNIQUE INDEX secret_sources_name
  ON secret_sources (organization_id, project_id, owner_user_id, name) NULLS NOT DISTINCT
  WHERE removed_at IS NULL;
