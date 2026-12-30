-- Provider profiles that users manage: drafts, checks, new versions, and sessions tied to a version.
--
-- A profile whose current version never passed a check is new. It stays disabled until one is enabled.

ALTER TABLE provider_profile_versions
  -- validated_at: when it last passed the check, never cleared. checked_at: when it was last checked.
  ADD COLUMN checked_at timestamptz,
  -- What the last check found, in the provider's words.
  ADD COLUMN problems   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(problems) = 'array');
-- Until now only the seed made versions, and they are in use.
UPDATE provider_profile_versions SET validated_at = created_at, checked_at = created_at
  WHERE validated_at IS NULL;

GRANT INSERT, UPDATE (current_version, disabled_at) ON provider_profiles TO yoke_app;
-- Not `config`: a version never changes.
GRANT INSERT, UPDATE (capabilities, validated_at, checked_at, problems, credential_secret_id)
  ON provider_profile_versions TO yoke_app;

-- The version all machines of a session are launched with. Null: the profile's current one, for
-- sessions written by a release that does not know the column.
ALTER TABLE sessions
  ADD COLUMN provider_profile_version_id uuid,
  ADD FOREIGN KEY (organization_id, provider_profile_version_id)
    REFERENCES provider_profile_versions (organization_id, id);
UPDATE sessions s SET provider_profile_version_id = v.id
  FROM provider_profiles p JOIN provider_profile_versions v
    ON v.profile_id = p.id AND v.version = p.current_version
  WHERE p.id = s.provider_profile_id;
