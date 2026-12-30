-- Logins for harnesses (ADR 0008). The credential itself is in `secrets`.

CREATE TABLE harness_accounts (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  -- Null: everybody in the organization may use it. Otherwise only this user.
  owner_user_id   uuid        REFERENCES users,
  harness         text        NOT NULL CHECK (harness IN ('fake', 'claude-code', 'codex', 'antigravity')),
  mode            text        NOT NULL CHECK (mode IN ('api_key', 'subscription_stored')),
  label           text        NOT NULL,
  secret_id       uuid        NOT NULL,
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Set together with the revocation of the secret. The row stays, because sessions refer to it.
  revoked_at      timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id),
  -- A subscription belongs to one person and is never shared.
  CHECK (mode <> 'subscription_stored' OR owner_user_id IS NOT NULL)
);
CREATE UNIQUE INDEX harness_accounts_label
  ON harness_accounts (organization_id, owner_user_id, harness, label) NULLS NOT DISTINCT
  WHERE revoked_at IS NULL;
SELECT enable_tenant_isolation('harness_accounts');
GRANT SELECT, INSERT, UPDATE (revoked_at) ON harness_accounts TO yoke_app;

-- Null: the harness needs no login, or has one from the development environment.
ALTER TABLE sessions
  ADD COLUMN harness_account_id uuid,
  ADD FOREIGN KEY (organization_id, harness_account_id) REFERENCES harness_accounts (organization_id, id);
