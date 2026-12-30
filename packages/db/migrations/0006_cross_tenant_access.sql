-- The only ways to work across tenants. Everything else needs app.organization_id.
--
-- Chosen approach: narrow SECURITY DEFINER functions owned by yoke_system, a role that cannot log in
-- and has no BYPASSRLS. It reaches other tenants through the policies and column grants below, so a
-- function can touch nothing more than what is listed here. Machine and approval functions return
-- identifiers and lifecycle columns; the caller then opens the tenant's own transaction to act.
--
--   sign-in           user_organizations
--   runtime connect   consume_runtime_token
--   job queue         claim_jobs, renew_job_lease, complete_job, fail_job, enqueue_system_job
--   clock loop        machines_idle_due, machines_lifetime_due, approvals_overdue
--   reconciler        machines_live
--
-- ensure_partitions is owned by the migration owner instead, because it creates tables.

GRANT SELECT (id, disabled_at) ON users TO yoke_system;

CREATE POLICY system_access ON organizations FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, slug, name) ON organizations TO yoke_system;

CREATE POLICY system_access ON memberships FOR SELECT TO yoke_system USING (true);
GRANT SELECT (organization_id, user_id, role) ON memberships TO yoke_system;

CREATE POLICY system_access ON session_vms FOR SELECT TO yoke_system USING (true);
GRANT SELECT (
  id, organization_id, session_id, generation, profile_version_id, machine_key, status,
  status_changed_at, working, lifetime_deadline_at, idle_deadline_at
) ON session_vms TO yoke_system;

CREATE POLICY system_access ON approvals FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, organization_id, session_id, status, expires_at) ON approvals TO yoke_system;

CREATE POLICY system_access ON runtime_tokens TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT (organization_id, session_vm_id, token_hash, expires_at, used_at), UPDATE (used_at)
  ON runtime_tokens TO yoke_system;

CREATE POLICY system_access ON jobs TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON jobs TO yoke_system;

-- ---------------------------------------------------------------- Sign-in
CREATE FUNCTION user_organizations(p_user_id uuid)
  RETURNS TABLE (id uuid, slug text, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT o.id, o.slug, o.name, m.role
  FROM memberships m
  JOIN organizations o ON o.id = m.organization_id
  JOIN users u ON u.id = m.user_id
  WHERE m.user_id = p_user_id AND u.disabled_at IS NULL
  ORDER BY o.slug
$$;

-- ---------------------------------------------------------------- Runtime connect
-- The single UPDATE makes the token single use: a concurrent second call finds used_at set.
CREATE FUNCTION consume_runtime_token(p_token_hash text, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, session_id uuid, generation integer, machine_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  UPDATE runtime_tokens t SET used_at = p_now
  FROM session_vms vm
  WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > p_now
    AND vm.id = t.session_vm_id AND vm.status NOT IN ('destroying', 'destroyed', 'failed')
  RETURNING vm.organization_id, vm.session_id, vm.generation, vm.id
$$;

-- ---------------------------------------------------------------- Clock loop and reconciler
CREATE TYPE machine_ref AS (
  id                   uuid,
  organization_id      uuid,
  session_id           uuid,
  generation           integer,
  profile_version_id   uuid,
  machine_key          text,
  status               text,
  status_changed_at    timestamptz,
  lifetime_deadline_at timestamptz,
  idle_deadline_at     timestamptz
);

CREATE FUNCTION machines_idle_due(p_now timestamptz, p_limit integer) RETURNS SETOF machine_ref
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id, session_id, generation, profile_version_id, machine_key, status,
    status_changed_at, lifetime_deadline_at, idle_deadline_at
  FROM session_vms
  WHERE status = 'running' AND NOT working AND idle_deadline_at <= p_now
  ORDER BY idle_deadline_at LIMIT p_limit
$$;

CREATE FUNCTION machines_lifetime_due(p_now timestamptz, p_limit integer) RETURNS SETOF machine_ref
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id, session_id, generation, profile_version_id, machine_key, status,
    status_changed_at, lifetime_deadline_at, idle_deadline_at
  FROM session_vms
  WHERE status IN ('running', 'paused', 'pausing', 'resuming', 'booting') AND lifetime_deadline_at <= p_now
  ORDER BY lifetime_deadline_at LIMIT p_limit
$$;

-- Ordered by ID, so a caller can page with the last one it saw.
CREATE FUNCTION machines_live(p_after uuid, p_limit integer) RETURNS SETOF machine_ref
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id, session_id, generation, profile_version_id, machine_key, status,
    status_changed_at, lifetime_deadline_at, idle_deadline_at
  FROM session_vms
  WHERE status NOT IN ('destroyed', 'failed') AND (p_after IS NULL OR id > p_after)
  ORDER BY id LIMIT p_limit
$$;

CREATE FUNCTION approvals_overdue(p_now timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid, session_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id, session_id FROM approvals
  WHERE status = 'pending' AND expires_at <= p_now
  ORDER BY expires_at LIMIT p_limit
$$;

-- ---------------------------------------------------------------- Job queue
-- A job is due when nobody holds it, or when its holder's lease ran out.
CREATE FUNCTION claim_jobs(p_worker text, p_now timestamptz, p_lease_seconds integer, p_limit integer)
  RETURNS SETOF jobs
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT id FROM jobs
    WHERE finished_at IS NULL AND run_at <= p_now AND (leased_until IS NULL OR leased_until <= p_now)
    ORDER BY run_at LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE jobs SET leased_by = p_worker, leased_until = p_now + make_interval(secs => p_lease_seconds),
    attempts = jobs.attempts + 1
  FROM due WHERE jobs.id = due.id
  RETURNING jobs.*
$$;

-- The next three act only for the claim that still holds the job. `attempts` identifies the claim, so
-- a worker that lost its lease and then claimed the job again cannot confuse the two runs.
CREATE FUNCTION renew_job_lease(p_id uuid, p_worker text, p_attempt integer, p_leased_until timestamptz)
  RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH held AS (
    UPDATE jobs SET leased_until = p_leased_until
    WHERE id = p_id AND leased_by = p_worker AND attempts = p_attempt AND finished_at IS NULL
    RETURNING 1
  ) SELECT EXISTS (SELECT FROM held)
$$;

CREATE FUNCTION complete_job(p_id uuid, p_worker text, p_attempt integer, p_now timestamptz)
  RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH held AS (
    UPDATE jobs SET finished_at = p_now, leased_until = NULL, leased_by = NULL, last_error = NULL
    WHERE id = p_id AND leased_by = p_worker AND attempts = p_attempt AND finished_at IS NULL
    RETURNING 1
  ) SELECT EXISTS (SELECT FROM held)
$$;

-- Without p_retry_at the job is given up.
CREATE FUNCTION fail_job(
  p_id uuid, p_worker text, p_attempt integer, p_error text, p_now timestamptz, p_retry_at timestamptz
) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH held AS (
    UPDATE jobs SET last_error = p_error, leased_until = NULL, leased_by = NULL,
      run_at = coalesce(p_retry_at, run_at),
      finished_at = CASE WHEN p_retry_at IS NULL THEN p_now END
    WHERE id = p_id AND leased_by = p_worker AND attempts = p_attempt AND finished_at IS NULL
    RETURNING 1
  ) SELECT EXISTS (SELECT FROM held)
$$;

-- Platform work without an organization. Tenant jobs are inserted under the tenant's own policy.
CREATE FUNCTION enqueue_system_job(p_id uuid, p_kind text, p_key text, p_payload jsonb, p_run_at timestamptz)
  RETURNS SETOF jobs
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  INSERT INTO jobs (id, kind, key, payload, run_at) VALUES (p_id, p_kind, p_key, p_payload, p_run_at)
  ON CONFLICT (organization_id, kind, key) WHERE finished_at IS NULL DO UPDATE SET key = excluded.key
  RETURNING *
$$;

-- ---------------------------------------------------------------- Partitions
-- Creates the monthly partitions (UTC) of events and audit_log from this month to `months_ahead`
-- months from now, and returns the names of new ones. Safe to call at any time.
CREATE FUNCTION ensure_partitions(months_ahead integer) RETURNS SETOF text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC'
AS $$
DECLARE
  parent         text;
  first_day      timestamptz;
  partition_name text;
BEGIN
  IF months_ahead IS NULL OR months_ahead NOT BETWEEN 0 AND 12 THEN
    RAISE EXCEPTION 'months_ahead must be between 0 and 12';
  END IF;
  PERFORM pg_advisory_xact_lock(7205918);
  FOREACH parent IN ARRAY ARRAY['events', 'audit_log'] LOOP
    FOR month IN 0..months_ahead LOOP
      first_day := date_trunc('month', now()) + make_interval(months => month);
      partition_name := parent || to_char(first_day, '"_y"YYYY"m"MM');
      CONTINUE WHEN to_regclass('public.' || partition_name) IS NOT NULL;
      EXECUTE format(
        'CREATE TABLE public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
        partition_name, parent, first_day, first_day + interval '1 month'
      );
      -- Queries go through the parent and its policy. This covers direct access to the partition.
      PERFORM enable_tenant_isolation(partition_name::regclass);
      IF parent = 'events' THEN
        EXECUTE format('CREATE UNIQUE INDEX ON public.%I (session_id, seq)', partition_name);
        EXECUTE format('CREATE UNIQUE INDEX ON public.%I (turn_id, turn_seq)', partition_name);
      END IF;
      RETURN NEXT partition_name;
    END LOOP;
  END LOOP;
END
$$;
SELECT ensure_partitions(2);

-- ---------------------------------------------------------------- Ownership and access
DO $$
DECLARE
  signature regprocedure;
BEGIN
  -- A superuser can give functions away. Any other owner must be a member of the new owner, which
  -- also needs CREATE on the schema while it receives them.
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT yoke_system TO %I', current_user);
  END IF;
  GRANT CREATE ON SCHEMA public TO yoke_system;
  FOR signature IN
    SELECT p.oid FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
      'user_organizations', 'consume_runtime_token', 'machines_idle_due', 'machines_lifetime_due',
      'machines_live', 'approvals_overdue', 'claim_jobs', 'renew_job_lease', 'complete_job', 'fail_job',
      'enqueue_system_job', 'ensure_partitions'
    )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    IF signature <> 'ensure_partitions(integer)'::regprocedure THEN
      EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
    END IF;
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
