-- When a person last had a session open, for the mark of an answer that they have not seen.
CREATE TABLE session_views (
  organization_id uuid        NOT NULL REFERENCES organizations,
  user_id         uuid        NOT NULL REFERENCES users,
  session_id      uuid        NOT NULL,
  seen_at         timestamptz NOT NULL,
  PRIMARY KEY (organization_id, user_id, session_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
SELECT enable_tenant_isolation('session_views');
GRANT SELECT, INSERT, UPDATE (seen_at) ON session_views TO yoke_app;
