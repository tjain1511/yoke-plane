-- What the secret store (packages/secrets, ADR 0011) needs on top of 0004.
--
-- Roles: yoke_app writes sealed values and reads everything about a secret except `ciphertext` and
-- `nonce`. Those come only from open_secret(). It runs as yoke_system, which gets no `system_access`
-- policy here, so row-level security holds it to the tenant of the transaction as well.

-- Nothing could write to this table before, so it is empty.
ALTER TABLE secrets
  ADD COLUMN name         text NOT NULL,
  -- The data key, sealed with the key-encryption key `key_id`: IV, ciphertext and tag in one.
  ADD COLUMN wrapped_key  bytea NOT NULL,
  -- First 8 hex digits of the SHA-256 of the value, to tell two secrets apart.
  ADD COLUMN fingerprint  text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{8}$'),
  ADD COLUMN last_used_at timestamptz,
  -- Set together with emptying ciphertext and wrapped_key, so a revoked value is gone for good.
  ADD COLUMN revoked_at   timestamptz;
CREATE INDEX secrets_key ON secrets (organization_id, key_id) WHERE revoked_at IS NULL;

GRANT INSERT,
  SELECT (
    id, organization_id, owner_user_id, kind, name, key_id, wrapped_key, version, fingerprint,
    created_at, rotated_at, last_used_at, revoked_at
  ),
  UPDATE (ciphertext, nonce, wrapped_key, key_id, version, fingerprint, rotated_at, revoked_at)
  ON secrets TO yoke_app;

GRANT SELECT (id, organization_id, version, key_id, wrapped_key, nonce, ciphertext, revoked_at),
  UPDATE (last_used_at)
  ON secrets TO yoke_system;

-- The only way to a sealed value. Records the use.
CREATE FUNCTION open_secret(p_id uuid, p_now timestamptz)
  RETURNS TABLE (version integer, key_id text, wrapped_key bytea, nonce bytea, ciphertext bytea)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  UPDATE secrets s SET last_used_at = p_now
  WHERE s.id = p_id AND s.organization_id = current_organization_id() AND s.revoked_at IS NULL
  RETURNING s.version, s.key_id, s.wrapped_key, s.nonce, s.ciphertext
$$;

-- For work that visits every tenant one after the other. Ordered by ID, so a caller can page.
CREATE FUNCTION organization_refs(p_after uuid, p_limit integer) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT o.id FROM organizations o WHERE p_after IS NULL OR o.id > p_after ORDER BY o.id LIMIT p_limit
$$;

REVOKE EXECUTE ON FUNCTION open_secret, organization_refs FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_secret, organization_refs TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the functions, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION open_secret OWNER TO yoke_system;
ALTER FUNCTION organization_refs OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
