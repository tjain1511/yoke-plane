-- A session has the connectors of its plugins only when whoever gave it the plugin may use connectors
-- (ADR 0047). An API token can be allowed to start sessions and not to reach other systems.
ALTER TABLE session_plugins ADD COLUMN without_connectors boolean NOT NULL DEFAULT false;
