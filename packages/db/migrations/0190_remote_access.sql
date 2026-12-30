-- Shared ports with an address of their own, SSH, and what listens on a machine (ADR 0038, 0039).

-- ---------------------------------------------------------------- What a machine reports
ALTER TABLE session_vms
  -- [{ port, process }], as of the last report.
  ADD COLUMN listening_ports jsonb NOT NULL DEFAULT '[]',
  -- Those that were announced in the conversation. Each is announced once for a machine.
  ADD COLUMN announced_ports integer[] NOT NULL DEFAULT '{}',
  -- Where terminals and SSH logins start.
  ADD COLUMN work_directory text;

-- ---------------------------------------------------------------- Keys of people
-- Like a sign-in they belong to a person and not to an organization, so there is no policy.
CREATE TABLE user_ssh_keys (
  id           uuid        PRIMARY KEY,
  user_id      uuid        NOT NULL REFERENCES users,
  name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  type         text        NOT NULL,
  -- The public half, as SSH sends it, in base64.
  public_key   text        NOT NULL,
  fingerprint  text        NOT NULL,
  created_at   timestamptz NOT NULL,
  last_used_at timestamptz,
  -- Null while it works. A removed key stays, because grants point to it.
  removed_at   timestamptz
);
CREATE UNIQUE INDEX user_ssh_keys_one ON user_ssh_keys (user_id, fingerprint) WHERE removed_at IS NULL;
CREATE INDEX user_ssh_keys_fingerprint ON user_ssh_keys (fingerprint) WHERE removed_at IS NULL;
GRANT SELECT, INSERT, UPDATE (last_used_at, removed_at) ON user_ssh_keys TO yoke_app;

-- ---------------------------------------------------------------- Grants
-- `ssh` allows many connections, as `page` does. What goes through them is of the kinds `port` and `exec`,
-- and points to it with `page_grant_id`.
ALTER TABLE access_grants
  DROP CONSTRAINT access_grants_kind_check,
  DROP CONSTRAINT access_grants_port_check,
  DROP CONSTRAINT access_grants_page_check,
  ADD CONSTRAINT access_grants_kind_check CHECK (kind IN ('terminal', 'port', 'page', 'desktop', 'ssh', 'exec')),
  ADD CONSTRAINT access_grants_port_check CHECK ((kind IN ('port', 'page')) = (target_port IS NOT NULL)),
  ADD CONSTRAINT access_grants_page_check CHECK (page_grant_id IS NULL OR kind IN ('port', 'exec')),
  -- The first part of the host name of a page. The next page of the same port gets it again.
  ADD COLUMN page_name text,
  ADD COLUMN is_public boolean NOT NULL DEFAULT false,
  ADD COLUMN ssh_key_id uuid REFERENCES user_ssh_keys,
  -- Somebody who logs in with a key has no sign-in in a browser.
  ALTER COLUMN web_session_id DROP NOT NULL,
  ADD CONSTRAINT access_grants_origin_check CHECK (web_session_id IS NOT NULL OR ssh_key_id IS NOT NULL),
  ADD CONSTRAINT access_grants_public_check CHECK (NOT is_public OR kind = 'page');
CREATE UNIQUE INDEX access_grants_page_name ON access_grants (page_name)
  WHERE kind = 'page' AND ended_at IS NULL;
CREATE INDEX access_grants_ssh_login ON access_grants (ticket_hash) WHERE kind = 'ssh' AND ended_at IS NULL;
GRANT UPDATE (is_public) ON access_grants TO yoke_app;

-- Pages from before had no name, and their addresses do not exist any more.
UPDATE access_grants SET ended_at = now(), end_reason = 'expired' WHERE kind = 'page' AND ended_at IS NULL;

-- Who looks at a page, so that each of them can lose it.
ALTER TABLE access_page_visits
  ADD COLUMN user_id uuid REFERENCES users,
  ADD COLUMN web_session_id uuid REFERENCES web_sessions;

-- ---------------------------------------------------------------- Before the organization is known
GRANT SELECT (page_name, ticket_hash, web_session_id, ssh_key_id) ON access_grants TO yoke_system;
GRANT SELECT (id, organization_id) ON sessions TO yoke_system;

-- Pages and SSH grants that depend on this grant, session, sign-in or organization, or all of them.
-- Takes the place of `open_page_grants`, which stays until no older api runs.
CREATE FUNCTION open_shared_grants(p_now timestamptz, p_changed uuid, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM access_grants
  WHERE kind IN ('page', 'ssh') AND ended_at IS NULL AND expires_at > p_now
    AND (p_changed IS NULL OR p_changed IN (id, session_id, web_session_id, organization_id))
  ORDER BY id LIMIT p_limit
$$;
CREATE INDEX access_grants_open_shared ON access_grants (id)
  WHERE kind IN ('page', 'ssh') AND ended_at IS NULL;

CREATE FUNCTION open_page_named(p_name text, p_now timestamptz)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM access_grants
  WHERE page_name = p_name AND kind = 'page' AND ended_at IS NULL AND expires_at > p_now
$$;

-- By the hash of the name that somebody logs in with.
CREATE FUNCTION open_ssh_login(p_hash text, p_now timestamptz)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM access_grants
  WHERE ticket_hash = p_hash AND kind = 'ssh' AND ended_at IS NULL AND expires_at > p_now
$$;

-- For logins with a key, which name only the session.
CREATE FUNCTION organization_of_session(p_session uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT organization_id FROM sessions WHERE id = p_session
$$;

REVOKE EXECUTE ON FUNCTION open_shared_grants, open_page_named, open_ssh_login, organization_of_session
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_shared_grants, open_page_named, open_ssh_login, organization_of_session
  TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the functions, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION open_shared_grants OWNER TO yoke_system;
ALTER FUNCTION open_page_named OWNER TO yoke_system;
ALTER FUNCTION open_ssh_login OWNER TO yoke_system;
ALTER FUNCTION organization_of_session OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
