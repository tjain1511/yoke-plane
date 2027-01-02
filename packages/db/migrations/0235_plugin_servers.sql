-- A plugin brings the connectors for its servers (ADR 0058). When it goes, and another plugin needs the same
-- address, the connector goes on as that one's, with everybody's credentials for it. Its address still never
-- changes.
GRANT UPDATE (plugin_id, plugin_name, plugin_server) ON connectors TO yoke_app;
