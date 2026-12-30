-- A person can take a repository out of an open session. Its row stays for what refers to it.
ALTER TABLE session_repositories ADD COLUMN removed_at timestamptz;
GRANT UPDATE (removed_at) ON session_repositories TO yoke_app;
DROP INDEX session_repositories_name;
CREATE UNIQUE INDEX session_repositories_name ON session_repositories (session_id, host, lower(full_name))
  WHERE removed_at IS NULL;
