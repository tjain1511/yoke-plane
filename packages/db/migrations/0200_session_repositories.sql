-- A session can have several repositories, side by side on its machine (ADR 0036).
ALTER TABLE session_repositories
  -- The default names the rows that are there. New ones bring their own.
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The first is where the agent starts.
  ADD COLUMN position integer NOT NULL DEFAULT 0,
  -- Its name on the machine. Null before the clone, and for a clone of before this column.
  ADD COLUMN directory text;
ALTER TABLE session_repositories
  ALTER COLUMN id DROP DEFAULT,
  DROP CONSTRAINT session_repositories_pkey,
  ADD PRIMARY KEY (id),
  ADD UNIQUE (organization_id, id);
-- Hosts do not tell capital letters apart.
CREATE UNIQUE INDEX session_repositories_name ON session_repositories (session_id, host, lower(full_name));
GRANT UPDATE (directory) ON session_repositories TO yoke_app;

ALTER TABLE repository_operations
  -- Null: from before a session could have several.
  ADD COLUMN repository_id uuid,
  ADD FOREIGN KEY (organization_id, repository_id) REFERENCES session_repositories (organization_id, id);
