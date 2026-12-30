-- What a runtime has already been told, and why a runtime token was refused.

-- Set once the answer was sent to the runtime that asked. Null means it is still due.
ALTER TABLE approvals ADD COLUMN delivered_at timestamptz;
GRANT UPDATE (delivered_at) ON approvals TO yoke_app;
CREATE INDEX approvals_undelivered ON approvals (session_id)
  WHERE source = 'harness' AND status <> 'pending' AND delivered_at IS NULL;

-- yoke_app may already update every column of turns.
ALTER TABLE turns
  ADD COLUMN interrupt_requested_at timestamptz,
  ADD COLUMN interrupt_delivered_at timestamptz,
  ADD CHECK (interrupt_delivered_at IS NULL OR interrupt_requested_at IS NOT NULL);

-- Whom a token was issued for, used or not. The api uses it after consume_runtime_token returned
-- nothing, to tell a runtime that its machine is gone and to audit the refusal in the right tenant.
CREATE FUNCTION describe_runtime_token(p_token_hash text)
  RETURNS TABLE (organization_id uuid, session_id uuid, generation integer, machine_id uuid, machine_status text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT vm.organization_id, vm.session_id, vm.generation, vm.id, vm.status
  FROM runtime_tokens t JOIN session_vms vm ON vm.id = t.session_vm_id
  WHERE t.token_hash = p_token_hash
$$;
REVOKE EXECUTE ON FUNCTION describe_runtime_token FROM PUBLIC;
GRANT EXECUTE ON FUNCTION describe_runtime_token TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION describe_runtime_token OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
