-- Skills (ADR 0041): named instructions with files, in versions that never change. What is known about a
-- version is here; its content is in a table of its own, so that lists never touch it and another store can
-- take its place.
CREATE TABLE skills (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  -- One of the two at most: a personal skill, one of a project, or else one of the whole organization.
  owner_user_id   uuid        REFERENCES users,
  project_id      uuid,
  name            text        NOT NULL CHECK (name ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'),
  on_by_default   boolean     NOT NULL,
  current_version integer     NOT NULL CHECK (current_version > 0),
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL,
  disabled_at     timestamptz,
  removed_at      timestamptz,
  UNIQUE (organization_id, id),
  -- Lets a session keep the name, as for connectors.
  UNIQUE (organization_id, id, name),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  CHECK (num_nonnulls(owner_user_id, project_id) <= 1)
);
CREATE UNIQUE INDEX skills_name ON skills (organization_id, owner_user_id, project_id, name)
  NULLS NOT DISTINCT WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('skills');
GRANT SELECT, INSERT,
  UPDATE (on_by_default, current_version, updated_at, disabled_at, removed_at) ON skills TO yoke_app;

CREATE TABLE skill_versions (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  skill_id        uuid        NOT NULL,
  version         integer     NOT NULL CHECK (version > 0),
  description     text        NOT NULL,
  when_to_use     text        NOT NULL,
  -- Where it was written, uploaded or read, with the commit.
  origin          jsonb       NOT NULL,
  file_count      integer     NOT NULL CHECK (file_count >= 0),
  -- Of the instructions and the files. The package below is larger, because it is text.
  bytes           integer     NOT NULL CHECK (bytes > 0),
  package_bytes   integer     NOT NULL CHECK (package_bytes > 0),
  digest          text        NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  UNIQUE (organization_id, id),
  UNIQUE (skill_id, version),
  FOREIGN KEY (organization_id, skill_id) REFERENCES skills (organization_id, id)
);
SELECT enable_tenant_isolation('skill_versions');
GRANT SELECT, INSERT ON skill_versions TO yoke_app;

CREATE TABLE skill_contents (
  version_id      uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  -- The package that `digest` is of: 4 MiB of files in base64, and the text around them.
  content         bytea       NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 6291456),
  FOREIGN KEY (organization_id, version_id) REFERENCES skill_versions (organization_id, id)
);
-- Without another compression a part of it can be read by itself.
ALTER TABLE skill_contents ALTER COLUMN content SET STORAGE EXTERNAL;
SELECT enable_tenant_isolation('skill_contents');
GRANT SELECT, INSERT, DELETE ON skill_contents TO yoke_app;

-- The skills of a session. Its turns get the current version of each.
CREATE TABLE session_skills (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  skill_id        uuid        NOT NULL,
  -- Copied so that two skills with one name cannot meet in one session.
  skill_name      text        NOT NULL,
  granted_by      uuid        NOT NULL REFERENCES users,
  granted_at      timestamptz NOT NULL,
  PRIMARY KEY (session_id, skill_id),
  UNIQUE (session_id, skill_name),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, skill_id, skill_name) REFERENCES skills (organization_id, id, name)
);
CREATE INDEX session_skills_skill ON session_skills (skill_id);
SELECT enable_tenant_isolation('session_skills');
GRANT SELECT, INSERT, DELETE ON session_skills TO yoke_app;

-- Which versions a turn was given: what its machine may fetch, and later what the agent could know.
CREATE TABLE turn_skills (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  turn_id         uuid        NOT NULL,
  version_id      uuid        NOT NULL,
  PRIMARY KEY (turn_id, version_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id),
  FOREIGN KEY (organization_id, version_id) REFERENCES skill_versions (organization_id, id)
);
SELECT enable_tenant_isolation('turn_skills');
GRANT SELECT, INSERT, DELETE ON turn_skills TO yoke_app;
