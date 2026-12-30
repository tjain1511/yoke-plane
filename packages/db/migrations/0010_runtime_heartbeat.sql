-- When a machine's runtime was last heard from, so that one that goes silent is noticed.

-- Null until the first frame. yoke_app may already update every column of session_vms.
ALTER TABLE session_vms ADD COLUMN last_heartbeat_at timestamptz;
GRANT SELECT (last_heartbeat_at) ON session_vms TO yoke_system;

-- For the clock loop. A machine that just started to run has the full time to be heard from.
-- session_vms_live covers the search: few machines run at once.
CREATE FUNCTION machines_silent(p_since timestamptz, p_limit integer) RETURNS SETOF machine_ref
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id, session_id, generation, profile_version_id, machine_key, status,
    status_changed_at, lifetime_deadline_at, idle_deadline_at
  FROM session_vms
  WHERE status = 'running' AND greatest(last_heartbeat_at, status_changed_at) <= p_since
  ORDER BY id LIMIT p_limit
$$;

REVOKE EXECUTE ON FUNCTION machines_silent FROM PUBLIC;
GRANT EXECUTE ON FUNCTION machines_silent TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION machines_silent OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
