-- A machine is asked again for access when it has a new connection, because the last one may have lost the
-- question. It may be dialling with the token of the first one at that moment, so both work until one is used.
ALTER TABLE access_grants ADD COLUMN machine_token_hash_before text;
GRANT UPDATE (machine_token_hash_before) ON access_grants TO yoke_app;
