-- Pools of the organization's harness accounts, for work that no person starts.

ALTER TABLE harness_accounts
  -- When a pool last gave the account to a session.
  ADD COLUMN last_assigned_at     timestamptz,
  -- Failures of its login or its rate limit in a row, and until when it rests.
  ADD COLUMN consecutive_failures integer     NOT NULL DEFAULT 0,
  ADD COLUMN cooling_until        timestamptz,
  ADD COLUMN cooling_reason       text        CHECK (cooling_reason IN ('authentication', 'rate_limit')),
  ADD UNIQUE (organization_id, id, harness),
  ADD CHECK ((cooling_until IS NULL) = (cooling_reason IS NULL));
GRANT UPDATE (last_assigned_at, consecutive_failures, cooling_until, cooling_reason)
  ON harness_accounts TO yoke_app;

CREATE TABLE harness_account_pools (
  id                       uuid        PRIMARY KEY,
  organization_id          uuid        NOT NULL REFERENCES organizations,
  name                     text        NOT NULL,
  harness                  text        NOT NULL CHECK (harness IN ('fake', 'claude-code', 'codex', 'antigravity')),
  max_sessions_per_account integer     NOT NULL CHECK (max_sessions_per_account > 0),
  created_by               uuid        NOT NULL REFERENCES users,
  created_at               timestamptz NOT NULL,
  -- The row stays, because sessions and webhooks refer to it.
  removed_at               timestamptz,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, id, harness)
);
CREATE UNIQUE INDEX harness_account_pools_name
  ON harness_account_pools (organization_id, name) WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('harness_account_pools');
GRANT SELECT, INSERT, UPDATE (name, max_sessions_per_account, removed_at) ON harness_account_pools TO yoke_app;

CREATE TABLE harness_account_pool_members (
  organization_id uuid NOT NULL REFERENCES organizations,
  pool_id         uuid NOT NULL,
  account_id      uuid NOT NULL,
  -- In both references, so that a pool cannot hold an account of another harness.
  harness         text NOT NULL,
  PRIMARY KEY (pool_id, account_id),
  FOREIGN KEY (organization_id, pool_id, harness) REFERENCES harness_account_pools (organization_id, id, harness),
  FOREIGN KEY (organization_id, account_id, harness) REFERENCES harness_accounts (organization_id, id, harness)
);
SELECT enable_tenant_isolation('harness_account_pool_members');
GRANT SELECT, INSERT, DELETE ON harness_account_pool_members TO yoke_app;

ALTER TABLE sessions
  ADD COLUMN harness_account_pool_id uuid,
  ADD FOREIGN KEY (organization_id, harness_account_pool_id) REFERENCES harness_account_pools (organization_id, id),
  ADD CHECK (harness_account_pool_id IS NULL OR harness_account_id IS NOT NULL);
CREATE INDEX sessions_account ON sessions (harness_account_id) WHERE harness_account_id IS NOT NULL;
