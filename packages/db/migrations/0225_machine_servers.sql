-- MCP servers that a harness has in its own configuration on a machine (ADR 0053).

-- How the last turn that said something about them found them. Null: none did.
ALTER TABLE session_vms ADD COLUMN mcp_servers jsonb;

-- Servers that a file of a repository names, and that the owner of the session agreed to. The digest is of
-- the whole definition, so that one that changed is not among them any more.
CREATE TABLE session_repository_servers (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  digest          text        NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  name            text        NOT NULL,
  enabled_by      uuid        NOT NULL REFERENCES users,
  enabled_at      timestamptz NOT NULL,
  PRIMARY KEY (session_id, digest),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
SELECT enable_tenant_isolation('session_repository_servers');
GRANT SELECT, INSERT, DELETE ON session_repository_servers TO yoke_app;
