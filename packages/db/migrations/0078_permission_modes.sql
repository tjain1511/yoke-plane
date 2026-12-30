-- What a session chooses for its next turns. Null: the default that the settings give at that time.
ALTER TABLE sessions
  ADD COLUMN permission_mode text CHECK (permission_mode IN ('plan', 'ask', 'auto'));
-- What a turn runs in. Null in turns from before there were modes, which asked.
ALTER TABLE turns
  ADD COLUMN permission_mode text CHECK (permission_mode IN ('plan', 'ask', 'auto'));

-- The migration sees the rows of every tenant, also as an owner without BYPASSRLS.
ALTER TABLE sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE settings_values NO FORCE ROW LEVEL SECURITY;
-- The default is `auto` from now on. The sessions that exist go on asking until somebody chooses.
UPDATE sessions SET permission_mode = 'ask';
-- They kept the default of that time as their rule for built-in tools, which would forbid that choice for
-- good. Where an administrator set the rule, it stays.
UPDATE sessions
  SET settings = jsonb_set(settings, '{tools.builtinEffect,value}', '"allow"')
  WHERE settings -> 'tools.builtinEffect' @> '{"value": "ask", "source": "platform", "capped": false}'
    AND NOT EXISTS (
      SELECT FROM settings_values
      WHERE organization_id IS NULL AND key = 'tools.builtinEffect' AND has_value
    );
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE settings_values FORCE ROW LEVEL SECURITY;
