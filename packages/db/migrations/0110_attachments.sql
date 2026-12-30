-- Images that people send with their messages (ADR 0028). What is known about one is here; its bytes are
-- in a table of their own, so that reading a conversation never touches them and another store can take
-- their place.

-- Lets an attachment name its message together with the session and the organization of both.
ALTER TABLE messages ADD CONSTRAINT messages_of_session UNIQUE (organization_id, session_id, id);

CREATE TABLE attachments (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  uploaded_by     uuid        NOT NULL REFERENCES users,
  -- Null until a message was sent with it. One that never is gets deleted.
  session_id      uuid,
  message_id      uuid,
  -- Its place among the images of the message.
  position        integer     CHECK (position >= 0),
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- Read from the bytes, never from what the upload claimed.
  media_type      text        NOT NULL
    CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  bytes           integer     NOT NULL CHECK (bytes BETWEEN 1 AND 10485760),
  width           integer     NOT NULL CHECK (width BETWEEN 1 AND 8000),
  height          integer     NOT NULL CHECK (height BETWEEN 1 AND 8000),
  created_at      timestamptz NOT NULL,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, session_id, message_id)
    REFERENCES messages (organization_id, session_id, id) ON DELETE CASCADE,
  CHECK (num_nulls(session_id, message_id, position) IN (0, 3))
);
CREATE UNIQUE INDEX attachments_message ON attachments (message_id, position) WHERE message_id IS NOT NULL;
CREATE INDEX attachments_unsent ON attachments (created_at) WHERE message_id IS NULL;
SELECT enable_tenant_isolation('attachments');
GRANT SELECT, INSERT, DELETE, UPDATE (session_id, message_id, position) ON attachments TO yoke_app;

CREATE TABLE attachment_contents (
  attachment_id   uuid    PRIMARY KEY,
  organization_id uuid    NOT NULL REFERENCES organizations,
  content         bytea   NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 10485760),
  FOREIGN KEY (organization_id, attachment_id)
    REFERENCES attachments (organization_id, id) ON DELETE CASCADE
);
-- Images are compressed already, and without another compression a part of one can be read by itself.
ALTER TABLE attachment_contents ALTER COLUMN content SET STORAGE EXTERNAL;
SELECT enable_tenant_isolation('attachment_contents');
GRANT SELECT, INSERT ON attachment_contents TO yoke_app;

-- ---------------------------------------------------------------- Housekeeping
CREATE POLICY system_access ON attachments TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT (id, message_id, created_at), DELETE ON attachments TO yoke_system;

-- Deletes uploads from before a time that no message was sent with, and their bytes with them. At most
-- `p_limit` at once. Returns how many.
CREATE FUNCTION purge_unsent_attachments(p_before timestamptz, p_limit integer) RETURNS bigint
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH old AS (
    SELECT id FROM attachments WHERE message_id IS NULL AND created_at < p_before
    ORDER BY created_at LIMIT p_limit
  ), gone AS (
    -- Asked again, because one may have been sent since.
    DELETE FROM attachments a USING old WHERE a.id = old.id AND a.message_id IS NULL RETURNING a.id
  )
  SELECT count(*) FROM gone
$$;
REVOKE EXECUTE ON FUNCTION purge_unsent_attachments FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_unsent_attachments TO yoke_app;
-- The new owner needs CREATE on the schema while it receives the function, as in 0006.
GRANT CREATE ON SCHEMA public TO yoke_system;
ALTER FUNCTION purge_unsent_attachments OWNER TO yoke_system;
REVOKE CREATE ON SCHEMA public FROM yoke_system;
