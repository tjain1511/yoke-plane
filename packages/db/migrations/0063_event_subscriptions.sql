-- Outbound events: other systems learn what happens to sessions.

CREATE TABLE event_subscriptions (
  id                   uuid        PRIMARY KEY,
  organization_id      uuid        NOT NULL REFERENCES organizations,
  name                 text        NOT NULL,
  url                  text        NOT NULL,
  event_types          jsonb       NOT NULL CHECK (jsonb_typeof(event_types) = 'array'),
  -- Null: every project.
  project_id           uuid,
  include_content      boolean     NOT NULL,
  secret_id            uuid        NOT NULL,
  -- Null while it is enabled.
  disabled_reason      text        CHECK (disabled_reason IN ('user', 'failures')),
  -- Failed attempts in a row, over all deliveries.
  consecutive_failures integer     NOT NULL DEFAULT 0,
  created_by           uuid        NOT NULL REFERENCES users,
  created_at           timestamptz NOT NULL,
  removed_at           timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id)
);
SELECT enable_tenant_isolation('event_subscriptions');
GRANT SELECT, INSERT,
  UPDATE (
    name, url, event_types, project_id, include_content, disabled_reason, consecutive_failures, removed_at
  )
  ON event_subscriptions TO yoke_app;

-- Written in the transaction of what happened, together with the job that sends it.
CREATE TABLE event_deliveries (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  subscription_id uuid        NOT NULL,
  -- The same in every subscription and every redelivery.
  event_id        uuid        NOT NULL,
  event_type      text        NOT NULL,
  session_id      uuid        NOT NULL,
  -- The exact body, so that every attempt sends the same bytes.
  body            text        NOT NULL,
  status          text        NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  response_status integer,
  error           text,
  redelivery_of   uuid        REFERENCES event_deliveries ON DELETE SET NULL,
  created_at      timestamptz NOT NULL,
  finished_at     timestamptz,
  FOREIGN KEY (organization_id, subscription_id) REFERENCES event_subscriptions (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX event_deliveries_subscription ON event_deliveries (subscription_id, id DESC);
CREATE INDEX event_deliveries_age ON event_deliveries (created_at);
CREATE INDEX event_deliveries_redelivery ON event_deliveries (redelivery_of) WHERE redelivery_of IS NOT NULL;
SELECT enable_tenant_isolation('event_deliveries');
GRANT SELECT, INSERT, UPDATE (status, attempts, next_attempt_at, response_status, error, finished_at)
  ON event_deliveries TO yoke_app;

-- ---------------------------------------------------------------- Housekeeping
CREATE POLICY system_access ON webhook_deliveries TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT (id, received_at), DELETE ON webhook_deliveries TO yoke_system;
CREATE POLICY system_access ON event_deliveries TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT (id, created_at, status, redelivery_of), UPDATE (redelivery_of), DELETE
  ON event_deliveries TO yoke_system;

-- Forgets deliveries received or finished before a time. A webhook sent again after that is new.
CREATE FUNCTION purge_deliveries(p_before timestamptz) RETURNS bigint
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH inbound AS (
    DELETE FROM webhook_deliveries WHERE received_at < p_before RETURNING id
  ), outbound AS (
    DELETE FROM event_deliveries WHERE created_at < p_before AND status <> 'pending' RETURNING id
  )
  SELECT (SELECT count(*) FROM inbound) + (SELECT count(*) FROM outbound)
$$;

-- Receivers can be slow. Workers claim deliveries apart from other jobs, so that those do not wait
-- for them. `p_only`: only this kind, otherwise every other kind.
CREATE FUNCTION claim_jobs(
  p_worker text, p_now timestamptz, p_lease_seconds integer, p_limit integer, p_kind text, p_only boolean
)
  RETURNS SETOF jobs
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT id FROM jobs
    WHERE finished_at IS NULL AND run_at <= p_now AND (leased_until IS NULL OR leased_until <= p_now)
      AND (kind = p_kind) = p_only
    ORDER BY run_at LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE jobs SET leased_by = p_worker, leased_until = p_now + make_interval(secs => p_lease_seconds),
    attempts = jobs.attempts + 1
  FROM due WHERE jobs.id = due.id
  RETURNING jobs.*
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
      AND p.proname IN ('purge_deliveries', 'claim_jobs')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
