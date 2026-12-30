-- What machines were used for. Money is not recorded: providers charge in ways the platform does not see.

-- One machine generation, from when it was ordered until it was gone. The columns that reports group
-- by are copied, so that a report does not depend on what happens to the rest later.
CREATE TABLE usage_records (
  id                  uuid        PRIMARY KEY,
  organization_id     uuid        NOT NULL REFERENCES organizations,
  session_vm_id       uuid        NOT NULL UNIQUE,
  session_id          uuid        NOT NULL,
  project_id          uuid        NOT NULL,
  user_id             uuid        NOT NULL REFERENCES users,
  harness             text        NOT NULL CHECK (harness IN ('fake', 'claude-code', 'codex', 'antigravity')),
  provider_kind       text        NOT NULL CHECK (provider_kind IN ('local', 'daytona', 'aws-ec2', 'railway')),
  provider_profile_id uuid        NOT NULL,
  started_at          timestamptz NOT NULL,
  ended_at            timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, session_vm_id) REFERENCES session_vms (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, provider_profile_id) REFERENCES provider_profiles (organization_id, id),
  CHECK (ended_at >= started_at)
);
CREATE INDEX usage_records_time ON usage_records (organization_id, started_at);
CREATE INDEX usage_records_open ON usage_records (organization_id) WHERE ended_at IS NULL;
SELECT enable_tenant_isolation('usage_records');
GRANT SELECT, INSERT, UPDATE (ended_at) ON usage_records TO yoke_app;

-- A stretch of a machine's life in one state, so that any period can be added up exactly.
CREATE TABLE usage_segments (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  record_id       uuid        NOT NULL,
  -- Everything but paused counts as running: the machine exists and costs what a running one does.
  state           text        NOT NULL CHECK (state IN ('running', 'paused')),
  started_at      timestamptz NOT NULL,
  ended_at        timestamptz,
  FOREIGN KEY (organization_id, record_id) REFERENCES usage_records (organization_id, id),
  CHECK (ended_at >= started_at)
);
CREATE UNIQUE INDEX usage_segments_open ON usage_segments (record_id) WHERE ended_at IS NULL;
CREATE INDEX usage_segments_record ON usage_segments (record_id);
SELECT enable_tenant_isolation('usage_segments');
GRANT SELECT, INSERT, UPDATE (ended_at) ON usage_segments TO yoke_app;

-- Reports count turns by when they were asked for.
CREATE INDEX turns_created ON turns (organization_id, created_at);

-- ---------------------------------------------------------------- Reconciler
GRANT SELECT (destroyed_at) ON session_vms TO yoke_system;
CREATE POLICY system_access ON usage_records TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (ended_at) ON usage_records TO yoke_system;
CREATE POLICY system_access ON usage_segments TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (ended_at) ON usage_segments TO yoke_system;

-- Closes records whose machine is gone, at the time it went. The change of status does that already;
-- this is for a machine whose status was corrected in another way.
CREATE FUNCTION close_finished_usage() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH closed AS (
    UPDATE usage_records r
    SET ended_at = greatest(r.started_at, coalesce(vm.destroyed_at, vm.status_changed_at))
    FROM session_vms vm
    WHERE vm.id = r.session_vm_id AND r.ended_at IS NULL AND vm.status IN ('destroyed', 'failed')
    RETURNING r.id, r.ended_at
  ), segments AS (
    UPDATE usage_segments s SET ended_at = greatest(s.started_at, closed.ended_at)
    FROM closed WHERE s.record_id = closed.id AND s.ended_at IS NULL
  )
  SELECT count(*)::integer FROM closed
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
      AND p.proname IN ('close_finished_usage')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
