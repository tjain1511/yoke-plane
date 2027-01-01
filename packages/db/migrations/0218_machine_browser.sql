-- The browser that a person and the agent share on a machine, as of the last report (ADR 0052): who has it,
-- what the agent asked a person to do there, and the host of the last link. Null: none.
ALTER TABLE session_vms ADD COLUMN browser jsonb;
