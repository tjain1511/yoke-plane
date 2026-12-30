-- The sessions that a person keeps at the top of their list. Personal: nobody else sees them, and what
-- the session is does not change, so it is not audited.
CREATE TABLE session_pins (
  organization_id uuid        NOT NULL REFERENCES organizations,
  user_id         uuid        NOT NULL REFERENCES users,
  session_id      uuid        NOT NULL,
  pinned_at       timestamptz NOT NULL,
  PRIMARY KEY (organization_id, user_id, session_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
SELECT enable_tenant_isolation('session_pins');
GRANT SELECT, INSERT, DELETE ON session_pins TO yoke_app;
