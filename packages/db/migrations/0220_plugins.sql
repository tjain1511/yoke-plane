-- Plugins (ADR 0047): what somebody else wrote for an agent, in versions that never change. Kept the way skills
-- are: what a list shows of a version is here, and all of its files are in a table of their own.
CREATE TABLE plugins (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  -- One of the two at most: a personal plugin, one of a project, or else one of the whole organization.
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
CREATE UNIQUE INDEX plugins_name ON plugins (organization_id, owner_user_id, project_id, name)
  NULLS NOT DISTINCT WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('plugins');
GRANT SELECT, INSERT,
  UPDATE (on_by_default, current_version, updated_at, disabled_at, removed_at) ON plugins TO yoke_app;

CREATE TABLE plugin_versions (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  plugin_id       uuid        NOT NULL,
  version         integer     NOT NULL CHECK (version > 0),
  -- What it consists of, with every hook, server and script, and without any text or file.
  contents        jsonb       NOT NULL,
  -- Where it was uploaded or read, with the commit.
  origin          jsonb       NOT NULL,
  file_count      integer     NOT NULL CHECK (file_count >= 0),
  -- Of the files. The package below is larger, because it is text.
  bytes           integer     NOT NULL CHECK (bytes > 0),
  package_bytes   integer     NOT NULL CHECK (package_bytes > 0),
  digest          text        NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  UNIQUE (organization_id, id),
  UNIQUE (plugin_id, version),
  FOREIGN KEY (organization_id, plugin_id) REFERENCES plugins (organization_id, id)
);
SELECT enable_tenant_isolation('plugin_versions');
GRANT SELECT, INSERT ON plugin_versions TO yoke_app;

CREATE TABLE plugin_contents (
  version_id      uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  -- The package that `digest` is of: 16 MiB of files in base64, and the text of its parts.
  content         bytea       NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 33554432),
  FOREIGN KEY (organization_id, version_id) REFERENCES plugin_versions (organization_id, id)
);
-- Without another compression a part of it can be read by itself.
ALTER TABLE plugin_contents ALTER COLUMN content SET STORAGE EXTERNAL;
SELECT enable_tenant_isolation('plugin_contents');
GRANT SELECT, INSERT, DELETE ON plugin_contents TO yoke_app;

-- The plugins of a session. Its turns get the current version of each.
CREATE TABLE session_plugins (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  plugin_id       uuid        NOT NULL,
  -- Copied so that two plugins with one name cannot meet in one session.
  plugin_name     text        NOT NULL,
  granted_by      uuid        NOT NULL REFERENCES users,
  granted_at      timestamptz NOT NULL,
  PRIMARY KEY (session_id, plugin_id),
  UNIQUE (session_id, plugin_name),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (organization_id, plugin_id, plugin_name) REFERENCES plugins (organization_id, id, name)
);
CREATE INDEX session_plugins_plugin ON session_plugins (plugin_id);
SELECT enable_tenant_isolation('session_plugins');
GRANT SELECT, INSERT, DELETE ON session_plugins TO yoke_app;

-- Which versions a turn was given: what its machine may fetch, and later what the agent could know.
CREATE TABLE turn_plugins (
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  turn_id         uuid        NOT NULL,
  version_id      uuid        NOT NULL,
  PRIMARY KEY (turn_id, version_id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id),
  FOREIGN KEY (organization_id, version_id) REFERENCES plugin_versions (organization_id, id)
);
SELECT enable_tenant_isolation('turn_plugins');
GRANT SELECT, INSERT, DELETE ON turn_plugins TO yoke_app;
