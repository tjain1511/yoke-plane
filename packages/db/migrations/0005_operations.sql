-- Audit trail, job queue, idempotency records and settings.

-- Append-only: yoke_app gets no UPDATE or DELETE. Partitioned by month; see ensure_partitions() in 0006.
CREATE TABLE audit_log (
  id              uuid        NOT NULL,
  organization_id uuid        NOT NULL REFERENCES organizations,
  at              timestamptz NOT NULL,
  actor_user_id   uuid        REFERENCES users,
  actor_kind      text        NOT NULL CHECK (actor_kind IN ('user', 'system', 'runtime', 'api_token', 'webhook')),
  action          text        NOT NULL,
  target_type     text        NOT NULL,
  target_id       text,
  outcome         text        NOT NULL CHECK (outcome IN ('ok', 'denied', 'failed')),
  detail          jsonb       NOT NULL,
  PRIMARY KEY (id, at)
) PARTITION BY RANGE (at);
CREATE INDEX audit_log_target ON audit_log (organization_id, target_type, target_id, at DESC);
CREATE INDEX audit_log_recent ON audit_log (organization_id, id DESC);
SELECT enable_tenant_isolation('audit_log');
GRANT SELECT, INSERT ON audit_log TO yoke_app;

-- organization_id is null for platform work, which only the functions in 0006 can see.
CREATE TABLE jobs (
  id              uuid        PRIMARY KEY,
  organization_id uuid        REFERENCES organizations,
  kind            text        NOT NULL,
  key             text        NOT NULL,
  payload         jsonb       NOT NULL,
  run_at          timestamptz NOT NULL,
  attempts        integer     NOT NULL DEFAULT 0,
  leased_until    timestamptz,
  leased_by       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  -- Set with finished_at when the job was given up.
  last_error      text
);
-- Per organization, so one tenant's key can never block or reveal another's.
CREATE UNIQUE INDEX jobs_unfinished_key ON jobs (organization_id, kind, key) NULLS NOT DISTINCT
  WHERE finished_at IS NULL;
CREATE INDEX jobs_claim ON jobs (run_at) WHERE finished_at IS NULL;
SELECT enable_tenant_isolation('jobs');
-- UPDATE (key) only lets an enqueue return the unfinished job that already has its key.
GRANT SELECT, INSERT, UPDATE (key) ON jobs TO yoke_app;

CREATE TABLE idempotency_keys (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  actor           text        NOT NULL,
  key             text        NOT NULL,
  request_hash    text        NOT NULL,
  response        jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  UNIQUE (organization_id, actor, key)
);
SELECT enable_tenant_isolation('idempotency_keys');
GRANT SELECT, INSERT, UPDATE ON idempotency_keys TO yoke_app;

-- Structure only; the settings resolver and its grants come later. Platform rows have no organization
-- and stay invisible to tenants until a policy exposes them.
CREATE TABLE settings_values (
  id              uuid        PRIMARY KEY,
  organization_id uuid        REFERENCES organizations,
  scope           text        NOT NULL CHECK (scope IN ('platform', 'organization', 'project', 'user', 'session')),
  scope_id        uuid,
  key             text        NOT NULL,
  value           jsonb       NOT NULL,
  locked          boolean     NOT NULL DEFAULT false,
  cap             jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (organization_id, scope, scope_id, key),
  CHECK ((scope = 'platform') = (organization_id IS NULL)),
  CHECK ((scope = 'platform') = (scope_id IS NULL))
);
SELECT enable_tenant_isolation('settings_values');
GRANT SELECT ON settings_values TO yoke_app;

CREATE TABLE settings_changes (
  id              uuid        PRIMARY KEY,
  organization_id uuid        REFERENCES organizations,
  actor_user_id   uuid        REFERENCES users,
  via             text        NOT NULL,
  scope           text        NOT NULL CHECK (scope IN ('platform', 'organization', 'project', 'user', 'session')),
  scope_id        uuid,
  key             text        NOT NULL,
  before          jsonb,
  after           jsonb,
  outcome         text        NOT NULL,
  reason          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'platform') = (organization_id IS NULL))
);
SELECT enable_tenant_isolation('settings_changes');
GRANT SELECT ON settings_changes TO yoke_app;
