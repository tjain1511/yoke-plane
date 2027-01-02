-- People can delete a session for good (ADR 0056). `deleting`: nobody sees it any more, and its machines are
-- being destroyed. `deleted`: everything that was said and made in it is gone. Its row stays without a title,
-- as do those of its machines and turns, because usage counts them and a provider may still name them.
ALTER TABLE sessions DROP CONSTRAINT sessions_status_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_status_check
  CHECK (status IN ('open', 'archived', 'deleting', 'deleted'));
ALTER TABLE sessions
  ADD COLUMN deletion_requested_at timestamptz,
  ADD COLUMN deleted_at timestamptz,
  ADD CONSTRAINT sessions_deletion_dated
    CHECK ((status IN ('deleting', 'deleted')) = (deletion_requested_at IS NOT NULL)),
  ADD CONSTRAINT sessions_deleted_empty
    CHECK ((status = 'deleted') = (deleted_at IS NOT NULL) AND (status <> 'deleted' OR title = ''));
CREATE INDEX sessions_deleting ON sessions (id) WHERE status = 'deleting';

-- What goes with a session. Row-level security keeps each statement inside its organization. Usage, the audit
-- log, and the rows of sessions, machines and turns stay without the right to delete them.
GRANT DELETE ON messages, events, approvals, session_activities, activity_messages, access_grants,
  access_page_visits,
  session_repositories, workspace_overviews, artifacts, session_views, event_deliveries,
  webhook_conversations, runtime_tokens
  TO yoke_app;
-- The delivery stays, so that the same one is still recognised when it comes again. What it said goes.
GRANT UPDATE (payload_excerpt) ON webhook_deliveries TO yoke_app;

-- For the reconciler: deletions that are not done, oldest ID first, so that a caller can page.
CREATE FUNCTION sessions_deleting(p_after uuid, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM sessions
  WHERE status = 'deleting' AND (p_after IS NULL OR id > p_after)
  ORDER BY id LIMIT p_limit
$$;
REVOKE EXECUTE ON FUNCTION sessions_deleting FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sessions_deleting TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION sessions_deleting OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
