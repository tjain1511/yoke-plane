-- The values of a session are on its whole machine, not only in its turns (ADR 0057).

ALTER TABLE session_vms
  -- Since when its runtime holds values. Null: it has none, or it said that they are gone. Whoever pauses the
  -- machine waits for that.
  ADD COLUMN environment_at timestamptz,
  -- Whether its runtime takes them outside of turns. Null: it never said so.
  ADD COLUMN runtime_environment boolean;

-- Whether the session gets the token of its owner's GitHub connection, where the settings allow it.
ALTER TABLE sessions ADD COLUMN github_token boolean NOT NULL DEFAULT true;

-- A credential that a source made for a machine ends with the machine, or when the session does not get it any
-- more (`released_at`).
ALTER TABLE secret_leases
  ALTER COLUMN turn_id DROP NOT NULL,
  ADD COLUMN machine_id uuid,
  ADD COLUMN released_at timestamptz,
  ADD FOREIGN KEY (organization_id, machine_id) REFERENCES session_vms (organization_id, id),
  ADD CONSTRAINT secret_leases_holder CHECK ((turn_id IS NULL) <> (machine_id IS NULL));
CREATE INDEX secret_leases_machine ON secret_leases (organization_id, machine_id) WHERE ended_at IS NULL;
GRANT UPDATE (released_at) ON secret_leases TO yoke_app;
GRANT SELECT (machine_id, released_at) ON secret_leases TO yoke_system;

-- As before, and for machines: one that sleeps or is gone holds nothing that has to go on working.
CREATE OR REPLACE FUNCTION claim_secret_leases(p_now timestamptz, p_retry_at timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  UPDATE secret_leases l SET attempts = l.attempts + 1, next_attempt_at = p_retry_at
  WHERE l.id IN (
    SELECT due.id
    FROM secret_leases due
    JOIN secret_sources s ON s.id = due.source_id
    LEFT JOIN turns t ON t.id = due.turn_id
    LEFT JOIN session_vms m ON m.id = due.machine_id
    WHERE due.ended_at IS NULL AND due.next_attempt_at <= p_now
      AND (
        t.status NOT IN ('queued', 'dispatched', 'running', 'awaiting_approval')
        OR m.status IN ('paused', 'destroying', 'destroyed', 'failed')
        OR due.released_at IS NOT NULL
        OR s.disabled_at IS NOT NULL OR s.removed_at IS NOT NULL
        OR due.expires_at <= p_now
      )
    ORDER BY due.next_attempt_at
    LIMIT p_limit
    FOR UPDATE OF due SKIP LOCKED
  )
  RETURNING l.id, l.organization_id
$$;
