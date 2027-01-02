-- How large the provider made a machine, for people to read. Null: nobody knows.
ALTER TABLE session_vms ADD COLUMN size jsonb;
