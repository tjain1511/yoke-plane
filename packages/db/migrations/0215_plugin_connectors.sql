-- Connectors for the MCP servers that a plugin has at an address (ADR 0047). A session has such a connector
-- while it has the plugin, so it is never in `session_connectors`.
ALTER TABLE connectors
  ADD COLUMN plugin_id uuid,
  -- Copied, as sessions do. The name of a plugin never changes.
  ADD COLUMN plugin_name text,
  -- The plugin's own name for the server.
  ADD COLUMN plugin_server text,
  ADD CONSTRAINT connectors_plugin
    FOREIGN KEY (organization_id, plugin_id, plugin_name) REFERENCES plugins (organization_id, id, name),
  ADD CONSTRAINT connectors_plugin_whole CHECK (num_nonnulls(plugin_id, plugin_name, plugin_server) IN (0, 3)),
  ADD CONSTRAINT connectors_plugin_http CHECK (plugin_id IS NULL OR transport = 'http');
CREATE UNIQUE INDEX connectors_plugin_server ON connectors (organization_id, plugin_id, plugin_server)
  WHERE plugin_id IS NOT NULL AND removed_at IS NULL;
