-- API tokens and rate limits.

-- Set for the identity of a service token. It has a membership, so that everything that asks for a
-- user and their role works for it, but it is nobody: it cannot sign in, and lists of people leave it out.
ALTER TABLE users ADD COLUMN service_organization_id uuid REFERENCES organizations;
GRANT INSERT ON memberships TO yoke_app;

CREATE TABLE api_tokens (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  kind            text        NOT NULL CHECK (kind IN ('personal', 'service')),
  -- Who acts: the user who made a personal token, or the service token's own identity.
  user_id         uuid        NOT NULL REFERENCES users,
  name            text        NOT NULL,
  -- The visible part of the token, to find and to recognise it.
  prefix          text        NOT NULL UNIQUE,
  token_hash      text        NOT NULL,
  scopes          jsonb       NOT NULL CHECK (jsonb_typeof(scopes) = 'array'),
  project_id      uuid,
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  last_used_at    timestamptz,
  revoked_at      timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  CHECK (kind <> 'personal' OR user_id = created_by)
);
CREATE INDEX api_tokens_user ON api_tokens (organization_id, user_id);
SELECT enable_tenant_isolation('api_tokens');
GRANT SELECT, INSERT, UPDATE (last_used_at, revoked_at) ON api_tokens TO yoke_app;

-- Token buckets, shared by all replicas. `tokens` is what was left at `updated_at`.
CREATE TABLE rate_limits (
  organization_id uuid             NOT NULL REFERENCES organizations,
  bucket          text             NOT NULL,
  tokens          double precision NOT NULL,
  allowed         boolean          NOT NULL,
  updated_at      timestamptz      NOT NULL,
  PRIMARY KEY (organization_id, bucket)
);
SELECT enable_tenant_isolation('rate_limits');
GRANT SELECT, INSERT, UPDATE ON rate_limits TO yoke_app;

-- ---------------------------------------------------------------- Access by token, across tenants
CREATE POLICY system_access ON api_tokens FOR SELECT TO yoke_system USING (true);
GRANT SELECT (organization_id, id, prefix, token_hash, expires_at, revoked_at) ON api_tokens TO yoke_system;

-- Only says which organization to look in. The rest is read in the tenant's own transaction.
CREATE FUNCTION find_api_token(p_prefix text, p_token_hash text, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, token_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT t.organization_id, t.id FROM api_tokens t
  WHERE t.prefix = p_prefix AND t.token_hash = p_token_hash AND t.expires_at > p_now AND t.revoked_at IS NULL
$$;

-- Ownership and access, as in 0006.
DO $$
DECLARE
  signature regprocedure;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT yoke_system TO %I', current_user);
  END IF;
  GRANT CREATE ON SCHEMA public TO yoke_system;
  FOR signature IN
    SELECT p.oid FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('find_api_token')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
