-- Inbound webhooks: other systems start sessions and send messages.

CREATE TABLE webhook_endpoints (
  id                      uuid        PRIMARY KEY,
  organization_id         uuid        NOT NULL REFERENCES organizations,
  name                    text        NOT NULL,
  project_id              uuid        NOT NULL,
  -- Its sessions belong to this user and need their current role.
  owner_user_id           uuid        NOT NULL REFERENCES users,
  harness                 text        NOT NULL CHECK (harness IN ('fake', 'claude-code', 'codex', 'antigravity')),
  harness_account_id      uuid,
  harness_account_pool_id uuid,
  provider_profile_id     uuid,
  connector_ids           jsonb       NOT NULL CHECK (jsonb_typeof(connector_ids) = 'array'),
  prompt_template         text        NOT NULL,
  mode                    text        NOT NULL CHECK (mode IN ('new_session', 'message_to_session_by_key')),
  conversation_key_path   text,
  signature_scheme        text        NOT NULL CHECK (signature_scheme IN ('yoke_v1', 'github')),
  delivery_id_header      text        NOT NULL,
  store_payload_excerpt   boolean     NOT NULL,
  rate_limit_per_minute   integer     NOT NULL CHECK (rate_limit_per_minute > 0),
  enabled                 boolean     NOT NULL,
  secret_id               uuid        NOT NULL,
  -- Both, or neither: the secret before the last rotation, and until when it works.
  previous_secret_id      uuid,
  previous_secret_until   timestamptz,
  created_at              timestamptz NOT NULL,
  removed_at              timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, harness_account_id, harness) REFERENCES harness_accounts (organization_id, id, harness),
  FOREIGN KEY (organization_id, harness_account_pool_id, harness)
    REFERENCES harness_account_pools (organization_id, id, harness),
  FOREIGN KEY (organization_id, provider_profile_id) REFERENCES provider_profiles (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id),
  FOREIGN KEY (organization_id, previous_secret_id) REFERENCES secrets (organization_id, id),
  CHECK (harness_account_id IS NULL OR harness_account_pool_id IS NULL),
  CHECK (mode <> 'message_to_session_by_key' OR conversation_key_path IS NOT NULL),
  CHECK ((previous_secret_id IS NULL) = (previous_secret_until IS NULL))
);
SELECT enable_tenant_isolation('webhook_endpoints');
GRANT SELECT, INSERT,
  UPDATE (
    name, harness_account_id, harness_account_pool_id, provider_profile_id, connector_ids, prompt_template,
    mode, conversation_key_path, delivery_id_header, store_payload_excerpt, rate_limit_per_minute, enabled,
    secret_id, previous_secret_id, previous_secret_until, removed_at
  )
  ON webhook_endpoints TO yoke_app;

-- One row for each delivery, however often it is sent. Written before anything is started for it.
CREATE TABLE webhook_deliveries (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  endpoint_id     uuid        NOT NULL,
  -- The sender's ID for it.
  external_id     text        NOT NULL,
  payload_sha256  text        NOT NULL,
  payload_excerpt text,
  status          text        NOT NULL CHECK (status IN ('processing', 'accepted', 'refused', 'failed')),
  session_id      uuid,
  turn_id         uuid,
  error_code      text,
  error_message   text,
  retryable       boolean     NOT NULL DEFAULT false,
  attempts        integer     NOT NULL DEFAULT 1,
  duplicates      integer     NOT NULL DEFAULT 0,
  received_at     timestamptz NOT NULL,
  finished_at     timestamptz,
  UNIQUE (endpoint_id, external_id),
  FOREIGN KEY (organization_id, endpoint_id) REFERENCES webhook_endpoints (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id),
  CHECK ((status = 'accepted') = (turn_id IS NOT NULL)),
  CHECK ((status IN ('refused', 'failed')) = (error_code IS NOT NULL)),
  CHECK ((status = 'processing') = (finished_at IS NULL))
);
CREATE INDEX webhook_deliveries_endpoint ON webhook_deliveries (endpoint_id, id DESC);
CREATE INDEX webhook_deliveries_age ON webhook_deliveries (received_at);
SELECT enable_tenant_isolation('webhook_deliveries');
GRANT SELECT, INSERT,
  UPDATE (status, session_id, turn_id, error_code, error_message, retryable, attempts, duplicates, finished_at)
  ON webhook_deliveries TO yoke_app;

-- Everything signed that was accepted. The sender's ID is a header that nobody signed, so without this
-- a copied request could be sent again under another ID and count as new.
CREATE TABLE webhook_signatures (
  organization_id uuid NOT NULL REFERENCES organizations,
  endpoint_id     uuid NOT NULL,
  -- SHA-256 of what the signature covers.
  signed_sha256   text NOT NULL,
  delivery_id     uuid NOT NULL REFERENCES webhook_deliveries ON DELETE CASCADE,
  PRIMARY KEY (endpoint_id, signed_sha256),
  FOREIGN KEY (organization_id, endpoint_id) REFERENCES webhook_endpoints (organization_id, id)
);
CREATE INDEX webhook_signatures_delivery ON webhook_signatures (delivery_id);
SELECT enable_tenant_isolation('webhook_signatures');
GRANT SELECT, INSERT ON webhook_signatures TO yoke_app;

-- Which session goes on when a delivery has this key.
CREATE TABLE webhook_conversations (
  organization_id  uuid NOT NULL REFERENCES organizations,
  endpoint_id      uuid NOT NULL,
  conversation_key text NOT NULL,
  -- Null only while the first delivery of the key is being dealt with.
  session_id       uuid,
  PRIMARY KEY (endpoint_id, conversation_key),
  FOREIGN KEY (organization_id, endpoint_id) REFERENCES webhook_endpoints (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
SELECT enable_tenant_isolation('webhook_conversations');
GRANT SELECT, INSERT, UPDATE ON webhook_conversations TO yoke_app;

-- ---------------------------------------------------------------- Receiving, before the tenant is known
CREATE POLICY system_access ON webhook_endpoints FOR SELECT TO yoke_system USING (true);
GRANT SELECT (organization_id, id, removed_at) ON webhook_endpoints TO yoke_system;

CREATE FUNCTION webhook_endpoint_organization(p_id uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT organization_id FROM webhook_endpoints WHERE id = p_id AND removed_at IS NULL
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
      AND p.proname IN ('webhook_endpoint_organization')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
