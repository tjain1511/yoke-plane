-- Where secrets of sessions come from, and which sessions get them (ADR 0017). Values are never here:
-- a static value and every credential are in `secrets`, and what a source answers is stored nowhere.

CREATE TABLE secret_sources (
  id                   uuid        PRIMARY KEY,
  organization_id      uuid        NOT NULL REFERENCES organizations,
  -- Null: every project of the organization can use it.
  project_id           uuid,
  name                 text        NOT NULL,
  kind                 text        NOT NULL CHECK (kind IN ('static', 'vault', 'aws_role')),
  -- Without credentials. Changed only together with `credential_secret_id`.
  config               jsonb       NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  credential_secret_id uuid        NOT NULL,
  version              integer     NOT NULL DEFAULT 1,
  -- The last check of this version.
  checked_at           timestamptz,
  problem              text,
  created_by           uuid        NOT NULL REFERENCES users,
  created_at           timestamptz NOT NULL,
  disabled_at          timestamptz,
  -- Set together with the revocation of its credential and the end of its bindings.
  removed_at           timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, credential_secret_id) REFERENCES secrets (organization_id, id)
);
CREATE UNIQUE INDEX secret_sources_name
  ON secret_sources (organization_id, project_id, name) NULLS NOT DISTINCT WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('secret_sources');
GRANT SELECT, INSERT,
  UPDATE (name, config, credential_secret_id, version, checked_at, problem, disabled_at, removed_at)
  ON secret_sources TO yoke_app;

CREATE TABLE secret_bindings (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  source_id       uuid        NOT NULL,
  -- Null: for sessions of every project.
  project_id      uuid,
  -- `always` counts for every session of the scope, `optional` for those that choose it.
  mode            text        NOT NULL CHECK (mode IN ('always', 'optional')),
  -- { type: "environment", variables: { NAME: field } } or { type: "aws_container" }.
  delivery        jsonb       NOT NULL CHECK (jsonb_typeof(delivery) = 'object'),
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  removed_at      timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, source_id) REFERENCES secret_sources (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id)
);
CREATE INDEX secret_bindings_active ON secret_bindings (organization_id, project_id) WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('secret_bindings');
-- A binding never changes: what a session was given stays readable.
GRANT SELECT, INSERT, UPDATE (removed_at) ON secret_bindings TO yoke_app;

-- The optional bindings that sessions chose.
CREATE TABLE session_secret_bindings (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  binding_id      uuid        NOT NULL,
  chosen_by       uuid        NOT NULL REFERENCES users,
  chosen_at       timestamptz NOT NULL,
  PRIMARY KEY (session_id, binding_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, binding_id) REFERENCES secret_bindings (organization_id, id)
);
SELECT enable_tenant_isolation('session_secret_bindings');
GRANT SELECT, INSERT, DELETE ON session_secret_bindings TO yoke_app;
