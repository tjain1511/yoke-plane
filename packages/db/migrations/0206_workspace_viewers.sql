-- Looking at the files, the history and the outputs of a session (ADR 0037).

-- What the runtime said in its hello: which questions about its files it answers. Null: none.
ALTER TABLE session_vms ADD COLUMN runtime_workspace integer CHECK (runtime_workspace > 0);

-- Questions to a machine, with the answer until whoever asked has read it. They are worth nothing after
-- some seconds, and answers can have contents of files: they go to no log of the database, and are gone
-- after a crash.
CREATE UNLOGGED TABLE workspace_requests (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  session_vm_id   uuid        NOT NULL,
  -- As `WorkspaceTask` in packages/contracts has it.
  task            jsonb       NOT NULL CHECK (jsonb_typeof(task) = 'object'),
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  sent_at         timestamptz,
  -- `WorkspaceOutcome` as JSON text. Null: no answer yet.
  outcome         text,
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, session_vm_id) REFERENCES session_vms (organization_id, id)
);
ALTER TABLE workspace_requests ALTER COLUMN outcome SET STORAGE EXTERNAL;
CREATE INDEX workspace_requests_session ON workspace_requests (session_id);
CREATE INDEX workspace_requests_due ON workspace_requests (session_vm_id) WHERE sent_at IS NULL;
SELECT enable_tenant_isolation('workspace_requests');
GRANT SELECT, INSERT, DELETE, UPDATE (sent_at, outcome) ON workspace_requests TO yoke_app;

-- How the repositories of a session were when its machine last told. It outlives the machine.
CREATE TABLE workspace_overviews (
  session_id      uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  -- As `WorkspaceOverview` in packages/contracts has it.
  overview        jsonb       NOT NULL CHECK (jsonb_typeof(overview) = 'object'),
  reported_at     timestamptz NOT NULL,
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
SELECT enable_tenant_isolation('workspace_overviews');
GRANT SELECT, INSERT, UPDATE (overview, reported_at) ON workspace_overviews TO yoke_app;

-- Files that sessions produced. Like images, their bytes are in a table of their own (ADR 0028).
CREATE TABLE artifacts (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  -- Where the file was, from the workspace on. A new file there takes the place of the old one.
  path            text        NOT NULL CHECK (length(path) BETWEEN 1 AND 4096),
  title           text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  file_kind       text        NOT NULL CHECK (file_kind IN ('text', 'markdown', 'image', 'pdf', 'binary')),
  media_type      text        NOT NULL CHECK (length(media_type) BETWEEN 3 AND 200),
  bytes           integer     NOT NULL CHECK (bytes BETWEEN 0 AND 26214400),
  sha256          text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at      timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL,
  -- Somebody deleted it. The row stays, so that the same file is not kept again after the next turn.
  deleted_at      timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id)
);
-- A path can be longer than an entry of an index may be.
CREATE UNIQUE INDEX artifacts_path ON artifacts (session_id, md5(path));
SELECT enable_tenant_isolation('artifacts');
GRANT SELECT, INSERT,
  UPDATE (title, file_kind, media_type, bytes, sha256, updated_at, deleted_at) ON artifacts TO yoke_app;

CREATE TABLE artifact_contents (
  artifact_id     uuid    PRIMARY KEY,
  organization_id uuid    NOT NULL REFERENCES organizations,
  content         bytea   NOT NULL CHECK (octet_length(content) <= 26214400),
  FOREIGN KEY (organization_id, artifact_id) REFERENCES artifacts (organization_id, id) ON DELETE CASCADE
);
-- Without compression a part of one can be read by itself.
ALTER TABLE artifact_contents ALTER COLUMN content SET STORAGE EXTERNAL;
SELECT enable_tenant_isolation('artifact_contents');
GRANT SELECT, INSERT, DELETE, UPDATE (content) ON artifact_contents TO yoke_app;
