-- Signing in to a harness with the vendor's own program (ADR 0032). A row is a sign-in that waits for its
-- person, in the sign-in service under the same ID. It says whose it is and what comes of it, and nothing
-- of the login. Deleted when it ends, however it ends.
CREATE TABLE harness_sign_ins (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  user_id         uuid        NOT NULL REFERENCES users,
  harness         text        NOT NULL,
  -- The account that gets a new login. Null: a new account, with this label.
  account_id      uuid,
  label           text,
  expires_at      timestamptz NOT NULL,
  -- One at a time. Another one takes its place.
  UNIQUE (organization_id, user_id, harness),
  FOREIGN KEY (organization_id, account_id) REFERENCES harness_accounts (organization_id, id),
  CHECK ((account_id IS NULL) <> (label IS NULL))
);
SELECT enable_tenant_isolation('harness_sign_ins');
GRANT SELECT, INSERT, DELETE ON harness_sign_ins TO yoke_app;
