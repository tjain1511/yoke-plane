-- A turn starts without a connection, connector, skill, plugin or git account that does not work (ADR 0042).
ALTER TABLE secret_sources
  -- Whether turns refuse to start without it.
  ADD COLUMN required     boolean     NOT NULL DEFAULT false,
  -- Since when turns do not get it. Null: the last one did.
  ADD COLUMN failing_since timestamptz,
  ADD COLUMN failing_code  text
    CHECK (failing_code IN ('sign_in_required', 'disabled', 'not_allowed', 'unavailable')),
  ADD COLUMN failing_problem text,
  ADD CONSTRAINT secret_sources_failing
    CHECK ((failing_since IS NULL) = (failing_code IS NULL) AND (failing_since IS NULL) = (failing_problem IS NULL));
GRANT UPDATE (required, failing_since, failing_code, failing_problem) ON secret_sources TO yoke_app;

-- When somebody has to sign in again. Null when AWS does not say, and while pending.
ALTER TABLE aws_sign_ins ADD COLUMN ends_at timestamptz;

-- A row with it is about a binding that counts for every session of the scope: this one goes without it.
ALTER TABLE session_secret_bindings ADD COLUMN left_out boolean NOT NULL DEFAULT false;

-- What the last turn of a session started without, so that the conversation says it once and not for every
-- turn. A row goes when it works again, or when the session does not have it any more.
CREATE TABLE session_unavailable (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  kind            text        NOT NULL CHECK (kind IN ('connection', 'connector', 'skill', 'plugin', 'git_account')),
  -- Of the connection, connector, skill, plugin or git account.
  resource_id     uuid        NOT NULL,
  name            text        NOT NULL,
  code            text        NOT NULL CHECK (code IN ('sign_in_required', 'disabled', 'not_allowed', 'unavailable')),
  reason          text        NOT NULL,
  since           timestamptz NOT NULL,
  PRIMARY KEY (session_id, kind, resource_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
CREATE INDEX session_unavailable_resource ON session_unavailable (organization_id, kind, resource_id);
SELECT enable_tenant_isolation('session_unavailable');
GRANT SELECT, INSERT, UPDATE, DELETE ON session_unavailable TO yoke_app;
