-- Connections (ADR 0042): sources that sign in with an identity token of this installation, and the
-- credentials that they gave out and that can be ended before their time.

-- Null when the source signs in with an identity token, so that nothing is stored.
ALTER TABLE secret_sources
  ALTER COLUMN credential_secret_id DROP NOT NULL,
  ADD COLUMN last_used_at timestamptz;
GRANT UPDATE (last_used_at) ON secret_sources TO yoke_app;

-- What was implied until now. Existing roles may not allow their keys to be tagged.
UPDATE secret_sources
  SET config = '{"auth": "access_key", "audience": "sts.amazonaws.com", "sessionTags": false}'::jsonb || config
  WHERE kind = 'aws_role';
UPDATE secret_sources
  SET config = '{"audience": "vault", "tokenPolicies": [], "tokenSeconds": 3600}'::jsonb || config
  WHERE kind = 'vault';

-- The key pairs with which this installation signs identity tokens. They belong to no organization. The
-- private key is sealed like a secret; the public one is what everybody may read at the issuer.
CREATE TABLE identity_keys (
  id          uuid        PRIMARY KEY,
  public_jwk  jsonb       NOT NULL CHECK (jsonb_typeof(public_jwk) = 'object'),
  ciphertext  bytea       NOT NULL,
  nonce       bytea       NOT NULL,
  wrapped_key bytea       NOT NULL,
  key_id      text        NOT NULL,
  created_at  timestamptz NOT NULL
);
GRANT SELECT, INSERT, UPDATE (wrapped_key, key_id) ON identity_keys TO yoke_app;

-- A credential that a source made for one turn and that this platform can end. What it takes to end it is
-- in `secrets`, and is deleted with the end.
CREATE TABLE secret_leases (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  source_id       uuid        NOT NULL,
  session_id      uuid        NOT NULL,
  turn_id         uuid        NOT NULL,
  secret_id       uuid        NOT NULL,
  created_at      timestamptz NOT NULL,
  -- When it ends by itself. Null when nobody knows.
  expires_at      timestamptz,
  attempts        integer     NOT NULL DEFAULT 0,
  -- Not before this. Also keeps two processes from ending it at the same time.
  next_attempt_at timestamptz NOT NULL,
  ended_at        timestamptz,
  -- `revoked`, `expired`, or `failed` when the source refused to end it.
  outcome         text        CHECK (outcome IN ('revoked', 'expired', 'failed')),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, source_id) REFERENCES secret_sources (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id),
  CHECK ((ended_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX secret_leases_open ON secret_leases (next_attempt_at) WHERE ended_at IS NULL;
SELECT enable_tenant_isolation('secret_leases');
GRANT SELECT, INSERT, UPDATE (ended_at, outcome) ON secret_leases TO yoke_app;

CREATE POLICY system_access ON secret_leases TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT (id, organization_id, source_id, turn_id, expires_at, attempts, next_attempt_at, ended_at),
  UPDATE (attempts, next_attempt_at) ON secret_leases TO yoke_system;
CREATE POLICY system_access ON turns FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, organization_id, status) ON turns TO yoke_system;
CREATE POLICY system_access ON secret_sources FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, organization_id, disabled_at, removed_at) ON secret_sources TO yoke_system;

-- Takes leases that should end now, because their turn is over or somebody turned their source off. Nobody
-- else gets them until `p_retry_at`.
CREATE FUNCTION claim_secret_leases(p_now timestamptz, p_retry_at timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  UPDATE secret_leases l SET attempts = l.attempts + 1, next_attempt_at = p_retry_at
  WHERE l.id IN (
    SELECT due.id
    FROM secret_leases due
    JOIN secret_sources s ON s.id = due.source_id
    JOIN turns t ON t.id = due.turn_id
    WHERE due.ended_at IS NULL AND due.next_attempt_at <= p_now
      AND (
        t.status NOT IN ('queued', 'dispatched', 'running', 'awaiting_approval')
        OR s.disabled_at IS NOT NULL OR s.removed_at IS NOT NULL
        OR due.expires_at <= p_now
      )
    ORDER BY due.next_attempt_at
    LIMIT p_limit
    FOR UPDATE OF due SKIP LOCKED
  )
  RETURNING l.id, l.organization_id
$$;

REVOKE EXECUTE ON FUNCTION claim_secret_leases FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_secret_leases TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION claim_secret_leases OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
