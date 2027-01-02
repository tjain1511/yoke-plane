-- Pages of ports follow the servers that they show (ADR 0038, points 7 to 10).
ALTER TABLE access_grants
  -- Opened for a server that the machine reported. It ends soon after the server does.
  ADD COLUMN follows_server boolean NOT NULL DEFAULT false,
  -- Since when that server is gone. Null: it listens, or none was ever seen.
  ADD COLUMN server_gone_at timestamptz,
  ADD CONSTRAINT access_grants_server_check
    CHECK (kind = 'page' OR (NOT follows_server AND server_gone_at IS NULL)),
  DROP CONSTRAINT access_grants_end_reason_check,
  ADD CONSTRAINT access_grants_end_reason_check CHECK (end_reason IN (
    'closed', 'expired', 'unused', 'idle', 'ended_by_user', 'ended_by_admin', 'session_ended',
    'machine_paused', 'machine_stopped', 'signed_out', 'permission_lost', 'disabled',
    'machine_unreachable', 'refused_by_machine', 'platform_unavailable', 'server_stopped'));
GRANT UPDATE (server_gone_at) ON access_grants TO yoke_app;

-- Pages that are open now did not say how they were opened. Those without a name of their own, on a port that
-- the machine reported, came from its list. The next report says which servers are gone.
UPDATE access_grants g SET follows_server = true
FROM session_vms m
WHERE m.id = g.session_vm_id AND g.kind = 'page' AND g.ended_at IS NULL AND g.label IS NULL
  AND g.target_port = ANY (m.announced_ports);
