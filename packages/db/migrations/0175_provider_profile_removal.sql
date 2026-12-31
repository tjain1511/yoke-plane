-- Deleting provider profiles. One that nothing refers to is erased. Any other stays for the history, and
-- is `removing` until the provider was searched for machines that were left there.
ALTER TABLE provider_profiles
  ADD COLUMN removing_at   timestamptz,
  ADD COLUMN removed_at    timestamptz,
  -- Why the search cannot finish yet. Never holds a secret.
  ADD COLUMN removal_error text;
GRANT DELETE, UPDATE (removing_at, removed_at, removal_error) ON provider_profiles TO yoke_app;
GRANT DELETE ON provider_profile_versions TO yoke_app;

-- A removed profile gives its name free. This contracts in the same release, not one later: an api or a
-- development seed of the previous release names the old constraint, and cannot create a provider profile
-- after this. Stop the old services first, as the hosted installer does.
ALTER TABLE provider_profiles DROP CONSTRAINT provider_profiles_organization_id_name_key;
CREATE UNIQUE INDEX provider_profiles_name ON provider_profiles (organization_id, name)
  WHERE removed_at IS NULL;

-- As in 0008, without removed ones. Their credentials are gone, so the provider cannot be asked.
GRANT SELECT (removed_at) ON provider_profiles TO yoke_system;
CREATE OR REPLACE FUNCTION provider_profile_refs(p_after uuid, p_limit integer)
  RETURNS TABLE (id uuid, organization_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id, organization_id FROM provider_profiles
  WHERE removed_at IS NULL AND (p_after IS NULL OR id > p_after)
  ORDER BY id LIMIT p_limit
$$;
