-- Connectors: MCP servers that sessions reach through the gateway (ADR 0012). Credentials are in
-- `secrets`; the tables here hold references only.

CREATE TABLE connectors (
  id                  uuid        PRIMARY KEY,
  organization_id     uuid        NOT NULL REFERENCES organizations,
  -- Null: everybody in the organization may use it. Otherwise only this user.
  owner_user_id       uuid        REFERENCES users,
  -- Part of every tool name the agent sees, so it never changes.
  name                text        NOT NULL CHECK (name ~ '^[a-z0-9]([a-z0-9-]{0,22}[a-z0-9])?$'),
  display_name        text        NOT NULL,
  transport           text        NOT NULL CHECK (transport IN ('http', 'stdio')),
  url                 text,
  command             text,
  args                jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(args) = 'array'),
  -- Variables of a command. Not for secrets.
  environment         jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(environment) = 'object'),
  auth                text        NOT NULL CHECK (auth IN ('none', 'static_header', 'bearer_token', 'oauth')),
  header_name         text,
  credential_variable text,
  credential_mode     text        NOT NULL CHECK (credential_mode IN ('per_user', 'shared')),
  default_effect      text        NOT NULL CHECK (default_effect IN ('allow', 'ask', 'deny')),
  allow_read_only     boolean     NOT NULL,
  policy_locked       boolean     NOT NULL,
  -- The last tool list: [{ name, hash, definition }]. Null until the server answered once.
  tools               jsonb       CHECK (jsonb_typeof(tools) = 'array'),
  tools_hash          text,
  tools_refreshed_at  timestamptz,
  tools_changed_at    timestamptz,
  -- What the last refresh changed: { added, removed, changed }. Null for the first one.
  tools_changes       jsonb,
  -- Why the last attempt to list the tools failed.
  refresh_problem     text,
  created_by          uuid        NOT NULL REFERENCES users,
  created_at          timestamptz NOT NULL DEFAULT now(),
  disabled_at         timestamptz,
  -- Set together with the revocation of its credentials and grants.
  removed_at          timestamptz,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, id, name),
  CHECK (transport <> 'http' OR (url IS NOT NULL AND command IS NULL)),
  CHECK (transport <> 'stdio' OR (command IS NOT NULL AND url IS NULL)),
  -- A shared credential of one person makes no sense, and a command runs on the platform's host.
  CHECK (owner_user_id IS NULL OR (credential_mode = 'per_user' AND transport = 'http')),
  CHECK (NOT policy_locked OR default_effect <> 'allow')
);
CREATE UNIQUE INDEX connectors_name
  ON connectors (organization_id, owner_user_id, name) NULLS NOT DISTINCT WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('connectors');
GRANT SELECT, INSERT,
  -- Not where it connects to: that would send stored credentials elsewhere.
  UPDATE (
    display_name, credential_mode, default_effect, allow_read_only, policy_locked, tools, tools_hash,
    tools_refreshed_at, tools_changed_at, tools_changes, refresh_problem, disabled_at, removed_at
  )
  ON connectors TO yoke_app;

CREATE TABLE connector_credentials (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  connector_id    uuid        NOT NULL,
  -- Null: the organization's, for connectors with credential_mode `shared`.
  user_id         uuid        REFERENCES users,
  secret_id       uuid        NOT NULL,
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Set together with the revocation of the secret.
  revoked_at      timestamptz,
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id)
);
CREATE UNIQUE INDEX connector_credentials_holder
  ON connector_credentials (organization_id, connector_id, user_id) NULLS NOT DISTINCT
  WHERE revoked_at IS NULL;
SELECT enable_tenant_isolation('connector_credentials');
GRANT SELECT, INSERT, UPDATE (revoked_at) ON connector_credentials TO yoke_app;

CREATE TABLE connector_tool_rules (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  connector_id    uuid        NOT NULL,
  -- Null: the connector's rule, for everybody. Otherwise this user's own.
  user_id         uuid        REFERENCES users,
  tool            text        NOT NULL,
  effect          text        NOT NULL CHECK (effect IN ('allow', 'ask', 'deny')),
  locked          boolean     NOT NULL,
  updated_by      uuid        NOT NULL REFERENCES users,
  updated_at      timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (organization_id, connector_id, user_id, tool),
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id),
  CHECK (NOT locked OR (user_id IS NULL AND effect <> 'allow'))
);
SELECT enable_tenant_isolation('connector_tool_rules');
GRANT SELECT, INSERT, DELETE, UPDATE (effect, locked, updated_by, updated_at)
  ON connector_tool_rules TO yoke_app;

-- Which connectors a session's agent may use now. Revoking deletes the row; the audit log keeps it.
CREATE TABLE session_connectors (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  connector_id    uuid        NOT NULL,
  -- Copied so that two connectors with one name, a shared and a personal one, cannot meet.
  connector_name  text        NOT NULL,
  granted_by      uuid        NOT NULL REFERENCES users,
  granted_at      timestamptz NOT NULL,
  PRIMARY KEY (session_id, connector_id),
  UNIQUE (session_id, connector_name),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, connector_id, connector_name) REFERENCES connectors (organization_id, id, name)
);
SELECT enable_tenant_isolation('session_connectors');
GRANT SELECT, INSERT, DELETE ON session_connectors TO yoke_app;

-- What the agent of one turn presents to the gateway. Works while the turn and its machine do.
CREATE TABLE gateway_tokens (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  session_vm_id   uuid        NOT NULL,
  turn_id         uuid        NOT NULL,
  token_hash      text        NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  FOREIGN KEY (organization_id, session_vm_id) REFERENCES session_vms (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id)
);
CREATE INDEX gateway_tokens_session ON gateway_tokens (session_id);
SELECT enable_tenant_isolation('gateway_tokens');
GRANT SELECT, INSERT, DELETE ON gateway_tokens TO yoke_app;

-- A request of the api to the gateway to list the tools of a connector as one user. The token
-- replaces a secret shared by the two services, and works once.
CREATE TABLE connector_refreshes (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  connector_id    uuid        NOT NULL,
  user_id         uuid        NOT NULL REFERENCES users,
  token_hash      text        NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id)
);
SELECT enable_tenant_isolation('connector_refreshes');
GRANT SELECT, INSERT, DELETE ON connector_refreshes TO yoke_app;

-- ---------------------------------------------------------------- Access by token, across tenants
CREATE POLICY system_access ON gateway_tokens FOR SELECT TO yoke_system USING (true);
GRANT SELECT (organization_id, session_vm_id, turn_id, token_hash, expires_at) ON gateway_tokens TO yoke_system;
CREATE POLICY system_access ON connector_refreshes TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, DELETE ON connector_refreshes TO yoke_system;

-- The caller then checks the turn, the session and its owner in the tenant's own transaction.
CREATE FUNCTION find_gateway_token(p_token_hash text, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, session_id uuid, generation integer, machine_id uuid, turn_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT vm.organization_id, vm.session_id, vm.generation, vm.id, t.turn_id
  FROM gateway_tokens t JOIN session_vms vm ON vm.id = t.session_vm_id
  WHERE t.token_hash = p_token_hash AND t.expires_at > p_now
    AND vm.status NOT IN ('destroying', 'destroyed', 'failed')
$$;

CREATE FUNCTION claim_connector_refresh(p_token_hash text, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, connector_id uuid, user_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH claimed AS (
    DELETE FROM connector_refreshes r WHERE r.token_hash = p_token_hash
    RETURNING r.organization_id, r.connector_id, r.user_id, r.expires_at
  )
  SELECT c.organization_id, c.connector_id, c.user_id FROM claimed c WHERE c.expires_at > p_now
$$;

REVOKE EXECUTE ON FUNCTION find_gateway_token, claim_connector_refresh FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_gateway_token, claim_connector_refresh TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the functions, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION find_gateway_token OWNER TO yoke_system;
ALTER FUNCTION claim_connector_refresh OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
