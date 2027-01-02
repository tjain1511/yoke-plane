-- What a provider is good for, for people who choose one. It is no part of a version, as the name is not.
ALTER TABLE provider_profiles ADD COLUMN note text CHECK (char_length(note) BETWEEN 1 AND 200);
GRANT UPDATE (note) ON provider_profiles TO yoke_app;
