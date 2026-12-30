-- Interactive access to session machines, relayed by the platform (ADR 0018).

-- What a machine's runtime can offer. Null until it connected, and for runtimes without access.
ALTER TABLE session_vms ADD COLUMN runtime_access text[];

CREATE TABLE access_grants (
  id                 uuid        PRIMARY KEY,
  organization_id    uuid        NOT NULL REFERENCES organizations,
  session_id         uuid        NOT NULL,
  session_vm_id      uuid        NOT NULL,
  generation         integer     NOT NULL,
  user_id            uuid        NOT NULL REFERENCES users,
  -- The sign-in it belongs to. When that ends, so does the access.
  web_session_id     uuid        NOT NULL REFERENCES web_sessions,
  kind               text        NOT NULL CHECK (kind IN ('terminal', 'port')),
  target_port        integer     CHECK (target_port BETWEEN 1 AND 65535),
  created_at         timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  -- For the browser's WebSocket. Works once.
  ticket_hash        text        NOT NULL,
  ticket_expires_at  timestamptz NOT NULL,
  ticket_used_at     timestamptz,
  -- The api instance that holds the browser's socket. Null: the runtime dials where it always does.
  dial_url           text,
  -- For the machine's socket. Made when the runtime is told to dial. Works once.
  machine_token_hash text,
  requested_at       timestamptz,
  machine_token_used_at timestamptz,
  connected_at       timestamptz,
  ended_at           timestamptz,
  end_reason         text        CHECK (end_reason IN (
    'closed', 'expired', 'unused', 'idle', 'ended_by_user', 'ended_by_admin', 'session_ended',
    'machine_paused', 'machine_stopped', 'signed_out', 'permission_lost', 'disabled',
    'machine_unreachable', 'refused_by_machine', 'platform_unavailable')),
  -- How much went through, never what.
  bytes_to_machine   bigint      NOT NULL DEFAULT 0,
  bytes_from_machine bigint      NOT NULL DEFAULT 0,
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, session_vm_id) REFERENCES session_vms (organization_id, id),
  CHECK ((kind = 'port') = (target_port IS NOT NULL)),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE INDEX access_grants_open ON access_grants (session_id) WHERE ended_at IS NULL;
CREATE INDEX access_grants_requests ON access_grants (session_vm_id)
  WHERE ended_at IS NULL AND requested_at IS NULL;
SELECT enable_tenant_isolation('access_grants');
GRANT SELECT, INSERT,
  UPDATE (ticket_used_at, dial_url, machine_token_hash, requested_at, machine_token_used_at,
    connected_at, ended_at, end_reason, bytes_to_machine, bytes_from_machine)
  ON access_grants TO yoke_app;

CREATE POLICY system_access ON access_grants FOR SELECT TO yoke_system USING (true);
GRANT SELECT (id, organization_id, expires_at, ticket_expires_at, ticket_used_at, ended_at)
  ON access_grants TO yoke_system;

-- Grants that no api instance ends by itself: nobody used the ticket, or the instance is gone.
CREATE FUNCTION stale_access_grants(p_now timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM access_grants
  WHERE ended_at IS NULL
    AND (expires_at <= p_now OR (ticket_used_at IS NULL AND ticket_expires_at <= p_now))
  ORDER BY id LIMIT p_limit
$$;

REVOKE EXECUTE ON FUNCTION stale_access_grants FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stale_access_grants TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION stale_access_grants OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
