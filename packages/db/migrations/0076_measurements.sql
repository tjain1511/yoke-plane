-- Counts over all organizations, for metrics. They name no organization and nothing that belongs to one.
GRANT SELECT (kind) ON provider_profiles TO yoke_system;
CREATE POLICY system_access ON provider_profile_versions FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, profile_id) ON provider_profile_versions TO yoke_system;

CREATE FUNCTION count_sessions() RETURNS TABLE (status text, sessions bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT status, count(*) FROM sessions GROUP BY status
$$;

CREATE FUNCTION count_live_machines() RETURNS TABLE (status text, provider text, machines bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT vm.status, p.kind, count(*)
  FROM session_vms vm
  JOIN provider_profile_versions v ON v.id = vm.profile_version_id
  JOIN provider_profiles p ON p.id = v.profile_id
  WHERE vm.status NOT IN ('destroyed', 'failed')
  GROUP BY vm.status, p.kind
$$;

-- `waiting` jobs are due and nobody holds them. `oldest_seconds` is how long the first of them waits.
CREATE FUNCTION measure_jobs(p_now timestamptz)
  RETURNS TABLE (kind text, waiting bigint, running bigint, later bigint, oldest_seconds float8)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT kind,
    count(*) FILTER (WHERE NOT held AND run_at <= p_now),
    count(*) FILTER (WHERE held),
    count(*) FILTER (WHERE NOT held AND run_at > p_now),
    coalesce(extract(epoch FROM p_now - min(run_at) FILTER (WHERE NOT held AND run_at <= p_now)), 0)::float8
  FROM (
    SELECT kind, run_at, coalesce(leased_until > p_now, false) AS held FROM jobs WHERE finished_at IS NULL
  ) open
  GROUP BY kind
$$;

REVOKE EXECUTE ON FUNCTION count_sessions, count_live_machines, measure_jobs FROM PUBLIC;
GRANT EXECUTE ON FUNCTION count_sessions, count_live_machines, measure_jobs TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the functions, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION count_sessions OWNER TO yoke_system;
ALTER FUNCTION count_live_machines OWNER TO yoke_system;
ALTER FUNCTION measure_jobs OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
