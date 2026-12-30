-- What the session controller needs across tenants, on top of 0006:
--
--   job queue    defer_job
--   reconciler   machines_by_key, provider_profile_refs

CREATE POLICY system_access ON provider_profiles FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, organization_id) ON provider_profiles TO yoke_system;

-- Hands a job back to run later, because it has to wait for something. Unlike fail_job this gives the
-- attempt back, so waiting never uses up the attempts that are meant for errors.
CREATE FUNCTION defer_job(p_id uuid, p_worker text, p_attempt integer, p_reason text, p_run_at timestamptz)
  RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH held AS (
    UPDATE jobs SET last_error = p_reason, leased_until = NULL, leased_by = NULL, run_at = p_run_at,
      attempts = attempts - 1
    WHERE id = p_id AND leased_by = p_worker AND attempts = p_attempt AND finished_at IS NULL
    RETURNING 1
  ) SELECT EXISTS (SELECT FROM held)
$$;

-- Tells an orphan from another tenant's machine. Returns every status, destroyed ones included.
CREATE FUNCTION machines_by_key(p_keys text[]) RETURNS SETOF machine_ref
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id, session_id, generation, profile_version_id, machine_key, status,
    status_changed_at, lifetime_deadline_at, idle_deadline_at
  FROM session_vms WHERE machine_key = ANY (p_keys)
$$;

-- Disabled profiles too: they may still hold machines. Ordered by ID, so a caller can page.
CREATE FUNCTION provider_profile_refs(p_after uuid, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM provider_profiles
  WHERE p_after IS NULL OR id > p_after
  ORDER BY id LIMIT p_limit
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
      AND p.proname IN ('defer_job', 'machines_by_key', 'provider_profile_refs')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
