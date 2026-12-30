-- Git accounts of people, and the repositories that sessions work in (ADR 0025). Tokens and client
-- secrets are in `secrets`; the tables here hold references, names and hashes only.

-- The App of an organization at a git host, with which its people connect. Without a row, the one from
-- the environment of the installation is used.
CREATE TABLE git_apps (
  organization_id  uuid        NOT NULL REFERENCES organizations,
  host             text        NOT NULL,
  -- The name in the App's own address.
  slug             text        NOT NULL,
  client_id        text        NOT NULL,
  client_secret_id uuid        NOT NULL,
  updated_by       uuid        NOT NULL REFERENCES users,
  updated_at       timestamptz NOT NULL,
  PRIMARY KEY (organization_id, host),
  FOREIGN KEY (organization_id, client_secret_id) REFERENCES secrets (organization_id, id)
);
SELECT enable_tenant_isolation('git_apps');
GRANT SELECT, INSERT, DELETE, UPDATE (slug, client_id, client_secret_id, updated_by, updated_at)
  ON git_apps TO yoke_app;

-- One identity of one person at a host. Connecting it again, in whichever way, brings the same row back,
-- and with it the sessions that use it.
CREATE TABLE git_accounts (
  id                    uuid        PRIMARY KEY,
  organization_id       uuid        NOT NULL REFERENCES organizations,
  user_id               uuid        NOT NULL REFERENCES users,
  host                  text        NOT NULL,
  -- The host's own ID, because people can change their login.
  host_user_id          text        NOT NULL,
  login                 text        NOT NULL,
  display_name          text,
  auth                  text        NOT NULL CHECK (auth IN ('app', 'token')),
  secret_id             uuid        NOT NULL,
  -- When it has to be connected again if it is not used before. Null: not known, or never.
  expires_at            timestamptz,
  -- Set when the host refused the credential.
  reconnect_required_at timestamptz,
  created_at            timestamptz NOT NULL,
  connected_at          timestamptz NOT NULL,
  revoked_at            timestamptz,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, user_id, host, host_user_id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id)
);
SELECT enable_tenant_isolation('git_accounts');
GRANT SELECT, INSERT,
  UPDATE (login, display_name, auth, secret_id, expires_at, reconnect_required_at, connected_at, revoked_at)
  ON git_accounts TO yoke_app;

-- A connection that was started and whose browser has not come back yet. Works once, for minutes. The
-- PKCE verifier is derived from the state and a key of the api, so it is stored nowhere.
CREATE TABLE git_oauth_states (
  state_hash      text        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  user_id         uuid        NOT NULL REFERENCES users,
  host            text        NOT NULL,
  -- As which App the browser was sent there.
  client_id       text        NOT NULL,
  expires_at      timestamptz NOT NULL
);
CREATE INDEX git_oauth_states_expiry ON git_oauth_states (organization_id, expires_at);
SELECT enable_tenant_isolation('git_oauth_states');
GRANT SELECT, INSERT, DELETE ON git_oauth_states TO yoke_app;

CREATE POLICY system_access ON git_oauth_states TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, DELETE ON git_oauth_states TO yoke_system;

-- The browser comes back without saying for which organization. Finding a state uses it up, whatever
-- happens next. The caller then checks the person and works in the tenant's own transaction.
CREATE FUNCTION claim_git_oauth_state(p_state_hash text)
  RETURNS SETOF git_oauth_states
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  DELETE FROM git_oauth_states s WHERE s.state_hash = p_state_hash RETURNING s.*
$$;
REVOKE EXECUTE ON FUNCTION claim_git_oauth_state FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_git_oauth_state TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION claim_git_oauth_state OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;

-- What a session works in. A session without a row works in an empty directory.
CREATE TABLE session_repositories (
  session_id      uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  host            text        NOT NULL,
  full_name       text        NOT NULL,
  -- Its page at the host.
  url             text        NOT NULL,
  -- Null: cloned as anybody could.
  account_id      uuid,
  -- What was asked for. Null: the default branch.
  requested_ref   text,
  -- What is checked out, as of the last turn. No branch while the commit is on none.
  branch          text,
  commit_sha      text,
  status          text        NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'cloning', 'ready', 'failed')),
  problem         text,
  -- The machine that has it. On any other one it has to be cloned.
  generation      integer,
  updated_at      timestamptz NOT NULL,
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, account_id) REFERENCES git_accounts (organization_id, id),
  CHECK ((status = 'failed') = (problem IS NOT NULL))
);
CREATE INDEX session_repositories_account ON session_repositories (account_id);
SELECT enable_tenant_isolation('session_repositories');
GRANT SELECT, INSERT, UPDATE (branch, commit_sha, status, problem, generation, updated_at)
  ON session_repositories TO yoke_app;

-- What the sessions of a webhook work in, as `SessionRepositoryInput` in packages/contracts has it.
ALTER TABLE webhook_endpoints ADD COLUMN repository jsonb CHECK (jsonb_typeof(repository) = 'object');
GRANT UPDATE (repository) ON webhook_endpoints TO yoke_app;
