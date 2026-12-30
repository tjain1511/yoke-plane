-- Pages of a port, opened in a browser tab (ADR 0024). A grant of the kind `page` lasts until it is
-- ended and allows many connections. Each of them is a grant of the kind `port` that points to it.
ALTER TABLE access_grants
  DROP CONSTRAINT access_grants_kind_check,
  DROP CONSTRAINT access_grants_check,
  ADD CONSTRAINT access_grants_kind_check CHECK (kind IN ('terminal', 'port', 'page')),
  ADD CONSTRAINT access_grants_port_check CHECK ((kind = 'terminal') = (target_port IS NULL)),
  ADD COLUMN label text CHECK (length(label) BETWEEN 1 AND 60),
  ADD COLUMN page_grant_id uuid,
  ADD CONSTRAINT access_grants_organization_id_id_key UNIQUE (organization_id, id),
  ADD CONSTRAINT access_grants_page_fkey
    FOREIGN KEY (organization_id, page_grant_id) REFERENCES access_grants (organization_id, id),
  ADD CONSTRAINT access_grants_page_check CHECK (page_grant_id IS NULL OR kind = 'port');

-- One browser that a page was opened in. The ticket comes with the address, works once, and is
-- exchanged for a cookie that only the address of this page gets.
CREATE TABLE access_page_visits (
  id                uuid        PRIMARY KEY,
  organization_id   uuid        NOT NULL REFERENCES organizations,
  grant_id          uuid        NOT NULL,
  ticket_hash       text        NOT NULL,
  ticket_expires_at timestamptz NOT NULL,
  -- Null until the ticket was used.
  cookie_hash       text,
  created_at        timestamptz NOT NULL,
  FOREIGN KEY (organization_id, grant_id) REFERENCES access_grants (organization_id, id)
);
CREATE INDEX access_page_visits_grant ON access_page_visits (organization_id, grant_id);
SELECT enable_tenant_isolation('access_page_visits');
GRANT SELECT, INSERT, UPDATE (cookie_hash) ON access_page_visits TO yoke_app;

GRANT SELECT (kind, session_id, web_session_id) ON access_grants TO yoke_system;

-- Open pages that depend on this grant, session, sign-in or organization, or all of them. No api
-- instance holds a socket for a page, so each one looks here when something changed.
CREATE FUNCTION open_page_grants(p_now timestamptz, p_changed uuid, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM access_grants
  WHERE kind = 'page' AND ended_at IS NULL AND expires_at > p_now
    AND (p_changed IS NULL OR p_changed IN (id, session_id, web_session_id, organization_id))
  ORDER BY id LIMIT p_limit
$$;
CREATE INDEX access_grants_open_pages ON access_grants (id) WHERE kind = 'page' AND ended_at IS NULL;

REVOKE EXECUTE ON FUNCTION open_page_grants FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_page_grants TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION open_page_grants OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
