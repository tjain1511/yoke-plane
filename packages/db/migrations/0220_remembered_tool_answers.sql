-- Answers that count for more than one call of a connector's tool (ADR 0022).

-- Set on a question whose answer the person may have remembered: not under a lock, and never for a question
-- of a harness.
ALTER TABLE approvals
  ADD COLUMN remember_connector_id uuid,
  ADD CONSTRAINT approvals_remember_connector
    FOREIGN KEY (organization_id, remember_connector_id) REFERENCES connectors (organization_id, id);

-- Tools that the owner of a session allowed for the rest of it. A lock beats them, and a change of the rule
-- deletes them.
CREATE TABLE session_tool_grants (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  connector_id    uuid        NOT NULL,
  -- The server's name for it, as in `connector_tool_rules`.
  tool            text        NOT NULL,
  granted_by      uuid        NOT NULL REFERENCES users,
  granted_at      timestamptz NOT NULL,
  PRIMARY KEY (session_id, connector_id, tool),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id)
);
CREATE INDEX session_tool_grants_connector ON session_tool_grants (connector_id, tool);
SELECT enable_tenant_isolation('session_tool_grants');
GRANT SELECT, INSERT, DELETE ON session_tool_grants TO yoke_app;
