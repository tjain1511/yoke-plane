-- A person can clear the conversation of a session: the agent starts over and knows nothing of the messages
-- until this one, also on a later machine. They stay in the history. Null: it was never cleared.
ALTER TABLE sessions ADD COLUMN cleared_through_seq bigint CHECK (cleared_through_seq > 0);
