-- A lost `welcome` must not strand a runtime. A token now stays valid until a token that was issued
-- in exchange for it is presented, instead of until its own first use.

-- replaces_id: the token this one was given in exchange for. Null for the first token of a machine.
-- used_at:     when it was first presented.
-- revoked_at:  when a newer token took its place.
ALTER TABLE runtime_tokens
  ADD COLUMN replaces_id uuid,
  ADD COLUMN revoked_at timestamptz,
  ADD UNIQUE (session_vm_id, id),
  -- A token and its successor always belong to one machine.
  ADD FOREIGN KEY (session_vm_id, replaces_id) REFERENCES runtime_tokens (session_vm_id, id);
-- What was used up under the old rule stays used up.
UPDATE runtime_tokens SET revoked_at = used_at WHERE used_at IS NOT NULL;

GRANT SELECT (id, replaces_id, revoked_at, created_at), UPDATE (revoked_at) ON runtime_tokens TO yoke_system;

-- A changed result type needs a new function.
DROP FUNCTION consume_runtime_token(text, timestamptz);
CREATE FUNCTION consume_runtime_token(p_token_hash text, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, session_id uuid, generation integer, machine_id uuid, token_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  -- One handshake of a machine at a time. Taken before anything is written, so the caller's
  -- transaction ID, which orders the machine's connections, grows with each handshake.
  SELECT pg_advisory_xact_lock(hashtextextended('runtime_token:' || t.session_vm_id, 0))
  FROM runtime_tokens t WHERE t.token_hash = p_token_hash;

  WITH presented AS (
    UPDATE runtime_tokens t SET used_at = coalesce(t.used_at, p_now)
    FROM session_vms vm
    WHERE t.token_hash = p_token_hash AND t.revoked_at IS NULL AND t.expires_at > p_now
      AND vm.id = t.session_vm_id AND vm.status NOT IN ('destroying', 'destroyed', 'failed')
    RETURNING t.id, t.replaces_id, t.created_at,
      vm.organization_id, vm.session_id, vm.generation, vm.id AS machine_id
  ), revoked AS (
    -- Its predecessor, and every other token given out for that predecessor: if two parties hold
    -- successors of one token, only the first to come back keeps its access.
    UPDATE runtime_tokens t SET revoked_at = p_now
    FROM presented p
    WHERE t.session_vm_id = p.machine_id AND t.id <> p.id AND t.revoked_at IS NULL
      AND (t.created_at < p.created_at OR t.id = p.replaces_id OR t.replaces_id = p.replaces_id)
  )
  SELECT organization_id, session_id, generation, machine_id, id FROM presented
$$;

REVOKE EXECUTE ON FUNCTION consume_runtime_token FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_runtime_token TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION consume_runtime_token OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
