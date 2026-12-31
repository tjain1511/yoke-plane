-- One-time SSH names can be turned off, and a session shows who is connected with SSH (ADR 0039).

-- An SSH connection that is open now. Several can belong to one grant. The api instance that holds it says
-- again and again that it is there, so one that an instance left behind when it died stops counting.
CREATE TABLE access_ssh_connections (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  grant_id        uuid        NOT NULL,
  opened_at       timestamptz NOT NULL,
  seen_at         timestamptz NOT NULL,
  FOREIGN KEY (organization_id, grant_id) REFERENCES access_grants (organization_id, id)
);
CREATE INDEX access_ssh_connections_grant ON access_ssh_connections (organization_id, grant_id);
SELECT enable_tenant_isolation('access_ssh_connections');
GRANT SELECT, INSERT, UPDATE (seen_at), DELETE ON access_ssh_connections TO yoke_app;

-- A name that a setting ended before its time, so that its use can be recorded. It lets nobody in.
GRANT SELECT (end_reason) ON access_grants TO yoke_system;
CREATE INDEX access_grants_disabled_ssh_login ON access_grants (ticket_hash)
  WHERE kind = 'ssh' AND end_reason = 'disabled';
CREATE FUNCTION disabled_ssh_login(p_hash text, p_now timestamptz)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM access_grants
  WHERE ticket_hash = p_hash AND kind = 'ssh' AND end_reason = 'disabled' AND expires_at > p_now
$$;
REVOKE EXECUTE ON FUNCTION disabled_ssh_login FROM PUBLIC;
GRANT EXECUTE ON FUNCTION disabled_ssh_login TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION disabled_ssh_login OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
