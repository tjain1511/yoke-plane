-- The request that asked for the turn. Every service writes it in the log lines about the turn, so that
-- they can be found together.
ALTER TABLE turns ADD COLUMN request_id uuid;
