-- Provider configuration and everything that belongs to a session.

-- Envelope-encrypted values. No grant to yoke_app until the secret store exists.
CREATE TABLE secrets (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  owner_user_id   uuid        REFERENCES users,
  kind            text        NOT NULL,
  ciphertext      bytea       NOT NULL,
  key_id          text        NOT NULL,
  nonce           bytea       NOT NULL,
  version         integer     NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  rotated_at      timestamptz,
  UNIQUE (organization_id, id)
);
SELECT enable_tenant_isolation('secrets');

CREATE TABLE provider_profiles (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  project_id      uuid,
  kind            text        NOT NULL CHECK (kind IN ('local', 'daytona', 'aws-ec2', 'railway')),
  name            text        NOT NULL,
  current_version integer     NOT NULL DEFAULT 1 CHECK (current_version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  disabled_at     timestamptz,
  UNIQUE (organization_id, name),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id)
);
SELECT enable_tenant_isolation('provider_profiles');
GRANT SELECT ON provider_profiles TO yoke_app;

CREATE TABLE provider_profile_versions (
  id                   uuid        PRIMARY KEY,
  organization_id      uuid        NOT NULL REFERENCES organizations,
  profile_id           uuid        NOT NULL,
  version              integer     NOT NULL CHECK (version > 0),
  schema_version       integer     NOT NULL DEFAULT 1,
  config               jsonb       NOT NULL,
  capabilities         jsonb       NOT NULL,
  credential_secret_id uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  validated_at         timestamptz,
  UNIQUE (profile_id, version),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, profile_id) REFERENCES provider_profiles (organization_id, id),
  FOREIGN KEY (organization_id, credential_secret_id) REFERENCES secrets (organization_id, id)
);
SELECT enable_tenant_isolation('provider_profile_versions');
GRANT SELECT ON provider_profile_versions TO yoke_app;

CREATE TABLE sessions (
  id                   uuid           PRIMARY KEY,
  organization_id      uuid           NOT NULL REFERENCES organizations,
  project_id           uuid           NOT NULL,
  owner_user_id        uuid           NOT NULL REFERENCES users,
  provider_profile_id  uuid           NOT NULL,
  harness              text           NOT NULL CHECK (harness IN ('fake', 'claude-code', 'codex', 'antigravity')),
  title                text           NOT NULL,
  status               text           NOT NULL CHECK (status IN ('open', 'archived')),
  -- Effective settings, fixed when the session is created. settings_sources names the scope of each.
  config_version       integer        NOT NULL DEFAULT 1,
  idle_timeout_seconds integer        NOT NULL CHECK (idle_timeout_seconds > 0),
  max_lifetime_seconds integer        NOT NULL CHECK (max_lifetime_seconds > 0),
  settings_sources     jsonb          NOT NULL,
  -- Milliseconds, like a JavaScript Date, so a page cursor made from it is exact.
  last_activity_at     timestamptz(3) NOT NULL,
  -- Appending locks this row to take the next number, so sequences have no gaps.
  next_message_seq     bigint         NOT NULL DEFAULT 1,
  next_event_seq       bigint         NOT NULL DEFAULT 1,
  created_at           timestamptz    NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, provider_profile_id) REFERENCES provider_profiles (organization_id, id)
);
CREATE INDEX sessions_owner_activity ON sessions (organization_id, owner_user_id, last_activity_at DESC);
CREATE INDEX sessions_activity ON sessions (organization_id, last_activity_at DESC);
SELECT enable_tenant_isolation('sessions');
GRANT SELECT, INSERT, UPDATE ON sessions TO yoke_app;

CREATE TABLE session_vms (
  id                   uuid        PRIMARY KEY,
  organization_id      uuid        NOT NULL REFERENCES organizations,
  session_id           uuid        NOT NULL,
  generation           integer     NOT NULL CHECK (generation > 0),
  profile_version_id   uuid        NOT NULL,
  machine_key          text        NOT NULL UNIQUE,
  provider_ref         jsonb,
  status               text        NOT NULL CHECK (status IN (
    'requested', 'provisioning', 'booting', 'running', 'pausing', 'paused', 'resuming',
    'destroying', 'destroyed', 'failed'
  )),
  status_changed_at    timestamptz NOT NULL,
  working              boolean     NOT NULL DEFAULT false,
  lifetime_deadline_at timestamptz NOT NULL,
  idle_deadline_at     timestamptz NOT NULL,
  harness_session_ref  text,
  failure              text,
  created_at           timestamptz NOT NULL,
  destroyed_at         timestamptz,
  UNIQUE (session_id, generation),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, profile_version_id) REFERENCES provider_profile_versions (organization_id, id),
  CHECK ((status = 'destroyed') = (destroyed_at IS NOT NULL))
);
-- A session never has two machines that may hold provider resources.
CREATE UNIQUE INDEX session_vms_one_live ON session_vms (session_id)
  WHERE status NOT IN ('destroyed', 'failed');
CREATE INDEX session_vms_idle_due ON session_vms (idle_deadline_at)
  WHERE status = 'running' AND NOT working;
CREATE INDEX session_vms_lifetime_due ON session_vms (lifetime_deadline_at)
  WHERE status IN ('running', 'paused', 'pausing', 'resuming', 'booting');
CREATE INDEX session_vms_live ON session_vms (status) WHERE status NOT IN ('destroyed', 'failed');
SELECT enable_tenant_isolation('session_vms');
GRANT SELECT, INSERT, UPDATE ON session_vms TO yoke_app;

CREATE TABLE turns (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  generation      integer,
  status          text        NOT NULL CHECK (status IN (
    'queued', 'dispatched', 'running', 'awaiting_approval', 'completed', 'failed', 'interrupted', 'cancelled'
  )),
  trigger         text        NOT NULL CHECK (trigger IN ('user', 'api', 'webhook')),
  error           text,
  usage           jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  ended_at        timestamptz,
  UNIQUE (session_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, generation) REFERENCES session_vms (session_id, generation)
);
CREATE INDEX turns_unfinished ON turns (session_id)
  WHERE status IN ('queued', 'dispatched', 'running', 'awaiting_approval');
SELECT enable_tenant_isolation('turns');
GRANT SELECT, INSERT, UPDATE ON turns TO yoke_app;

CREATE TABLE messages (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  seq             bigint      NOT NULL CHECK (seq > 0),
  role            text        NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  body            text        NOT NULL,
  turn_id         uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, seq),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id)
);
CREATE INDEX messages_turn ON messages (turn_id);
SELECT enable_tenant_isolation('messages');
GRANT SELECT, INSERT ON messages TO yoke_app;

-- Partitioned by month; ensure_partitions() in 0006 creates the partitions. A unique key on a
-- partitioned table must contain created_at, so UNIQUE (session_id, seq) and UNIQUE (turn_id, turn_seq)
-- are created on each partition instead. Across a month boundary the append, which holds the session
-- row lock while it takes the next number and looks for a duplicate, keeps them unique.
CREATE TABLE events (
  id              uuid        NOT NULL,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  seq             bigint      NOT NULL CHECK (seq > 0),
  turn_id         uuid,
  turn_seq        bigint      CHECK (turn_seq > 0),
  type            text        NOT NULL,
  payload         jsonb       NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id),
  CHECK (turn_seq IS NULL OR turn_id IS NOT NULL)
) PARTITION BY RANGE (created_at);
SELECT enable_tenant_isolation('events');
GRANT SELECT, INSERT ON events TO yoke_app;

CREATE TABLE approvals (
  id                  uuid        PRIMARY KEY,
  organization_id     uuid        NOT NULL REFERENCES organizations,
  session_id          uuid        NOT NULL,
  turn_id             uuid        NOT NULL,
  call_id             text        NOT NULL,
  -- The harness's own name for the question, needed to send the answer back to it.
  harness_approval_id text,
  source              text        NOT NULL CHECK (source IN ('harness', 'gateway')),
  connector           text        NOT NULL,
  tool                text        NOT NULL,
  arguments           jsonb       NOT NULL,
  status              text        NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'expired')),
  answered_by         uuid        REFERENCES users,
  answered_at         timestamptz,
  expires_at          timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- A resent frame must not ask the same question twice.
  UNIQUE (turn_id, source, call_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id)
);
CREATE INDEX approvals_pending ON approvals (session_id) WHERE status = 'pending';
CREATE INDEX approvals_overdue ON approvals (expires_at) WHERE status = 'pending';
SELECT enable_tenant_isolation('approvals');
GRANT SELECT, INSERT, UPDATE (status, answered_by, answered_at) ON approvals TO yoke_app;

CREATE TABLE runtime_tokens (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_vm_id   uuid        NOT NULL,
  token_hash      text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz,
  FOREIGN KEY (organization_id, session_vm_id) REFERENCES session_vms (organization_id, id)
);
SELECT enable_tenant_isolation('runtime_tokens');
GRANT SELECT, INSERT ON runtime_tokens TO yoke_app;
