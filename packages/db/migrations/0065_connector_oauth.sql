-- Signing in to connectors with OAuth (ADR 0016). Tokens and client secrets are in `secrets`; the
-- tables here hold references, addresses and hashes only.

-- Set when the server ended a sign-in and it could not be renewed. A new sign-in clears it.
ALTER TABLE connector_credentials ADD COLUMN sign_in_required_at timestamptz;
GRANT UPDATE (sign_in_required_at) ON connector_credentials TO yoke_app;

-- What the platform knows about the authorization server of a connector, and who it is there.
CREATE TABLE connector_oauth (
  connector_id             uuid        PRIMARY KEY,
  organization_id          uuid        NOT NULL REFERENCES organizations,
  -- Asked for at every sign-in. Empty: what the server names.
  scopes                   jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(scopes) = 'array'),
  -- Its issuer and endpoints, as they were discovered at the last sign-in.
  server                   jsonb       CHECK (jsonb_typeof(server) = 'object'),
  -- What tokens are asked for (RFC 8707).
  resource                 text,
  -- `entered` by an admin, or `registered` by the platform itself (RFC 7591).
  client_source            text        CHECK (client_source IN ('entered', 'registered')),
  client_id                text,
  client_secret_id         uuid,
  client_auth_method       text,
  client_secret_expires_at timestamptz,
  updated_by               uuid        NOT NULL REFERENCES users,
  updated_at               timestamptz NOT NULL,
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id),
  FOREIGN KEY (organization_id, client_secret_id) REFERENCES secrets (organization_id, id),
  CHECK ((client_id IS NULL) = (client_source IS NULL)),
  CHECK (client_id IS NOT NULL OR client_secret_id IS NULL),
  CHECK ((server IS NULL) = (resource IS NULL))
);
SELECT enable_tenant_isolation('connector_oauth');
GRANT SELECT, INSERT, DELETE,
  UPDATE (
    scopes, server, resource, client_source, client_id, client_secret_id, client_auth_method,
    client_secret_expires_at, updated_by, updated_at
  )
  ON connector_oauth TO yoke_app;

-- A sign-in that was started and whose browser has not come back yet. Works once, for minutes. The
-- PKCE verifier is derived from the state and a key of the api, so it is stored nowhere.
CREATE TABLE connector_oauth_states (
  state_hash      text        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  connector_id    uuid        NOT NULL,
  user_id         uuid        NOT NULL REFERENCES users,
  -- Whether the sign-in is for the whole organization.
  shared          boolean     NOT NULL,
  -- Whom the browser was sent to, and as which client.
  issuer          text        NOT NULL,
  client_id       text        NOT NULL,
  expires_at      timestamptz NOT NULL,
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id)
);
CREATE INDEX connector_oauth_states_expiry ON connector_oauth_states (organization_id, expires_at);
SELECT enable_tenant_isolation('connector_oauth_states');
GRANT SELECT, INSERT, DELETE ON connector_oauth_states TO yoke_app;

CREATE POLICY system_access ON connector_oauth_states TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, DELETE ON connector_oauth_states TO yoke_system;

-- The browser comes back without saying for which organization. Finding a state uses it up, whatever
-- happens next. The caller then checks the person and works in the tenant's own transaction.
CREATE FUNCTION claim_connector_oauth_state(p_state_hash text)
  RETURNS SETOF connector_oauth_states
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  DELETE FROM connector_oauth_states s WHERE s.state_hash = p_state_hash RETURNING s.*
$$;
REVOKE EXECUTE ON FUNCTION claim_connector_oauth_state FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_connector_oauth_state TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION claim_connector_oauth_state OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
