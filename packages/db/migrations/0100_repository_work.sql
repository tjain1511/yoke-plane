-- What sessions do in their repositories: a branch of their own, the changes on it, and the pull request
-- (ADR 0026).
ALTER TABLE session_repositories
  -- What the work is compared with, and where a pull request goes. Known after the clone.
  ADD COLUMN base_branch text,
  -- The branch to make for the session. Null: it works on what was checked out.
  ADD COLUMN work_branch text,
  -- The last report of the machine, as `RepositoryChanges` in packages/contracts has it.
  ADD COLUMN changes jsonb CHECK (jsonb_typeof(changes) = 'object'),
  ADD COLUMN changes_at timestamptz,
  -- As `PullRequest` in packages/contracts has it.
  ADD COLUMN pull_request jsonb CHECK (jsonb_typeof(pull_request) = 'object'),
  -- Set before the host is asked to open one, so that two requests do not do it at once.
  ADD COLUMN pull_request_asked_at timestamptz,
  ADD CONSTRAINT session_repositories_changes_dated CHECK ((changes IS NULL) = (changes_at IS NULL));
GRANT UPDATE (base_branch, changes, changes_at, pull_request, pull_request_asked_at)
  ON session_repositories TO yoke_app;

-- What somebody asked of the repository on a machine. It is sent there once: whoever asked sees that no
-- answer came, which is better than a commit that is made twice.
CREATE TABLE repository_operations (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  session_vm_id   uuid        NOT NULL,
  requested_by    uuid        NOT NULL REFERENCES users,
  -- What acted in their place, for the audit entry. Null for somebody at a browser.
  via             jsonb       CHECK (jsonb_typeof(via) = 'object'),
  -- As `RepositoryAction` in packages/contracts has it.
  action          jsonb       NOT NULL CHECK (jsonb_typeof(action) = 'object'),
  -- Whom a commit is attributed to.
  author          jsonb       CHECK (jsonb_typeof(author) = 'object'),
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  sent_at         timestamptz,
  -- As `RepositoryOutcome` in packages/contracts has it. Null: no answer yet.
  outcome         jsonb       CHECK (jsonb_typeof(outcome) = 'object'),
  ended_at        timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, session_vm_id) REFERENCES session_vms (organization_id, id),
  CHECK ((outcome IS NULL) = (ended_at IS NULL))
);
CREATE INDEX repository_operations_session ON repository_operations (session_id);
CREATE INDEX repository_operations_due ON repository_operations (session_vm_id) WHERE sent_at IS NULL;
SELECT enable_tenant_isolation('repository_operations');
GRANT SELECT, INSERT, DELETE, UPDATE (sent_at, outcome, ended_at) ON repository_operations TO yoke_app;
