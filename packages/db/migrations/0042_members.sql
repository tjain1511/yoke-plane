-- Changing and removing members, and invitations.

GRANT DELETE, UPDATE (role) ON memberships TO yoke_app;

-- Somebody who becomes a member when they sign in with this address. No mail is sent.
CREATE TABLE invitations (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  email           citext      NOT NULL,
  role            text        NOT NULL CHECK (role IN ('viewer', 'member', 'admin', 'owner')),
  status          text        NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked')),
  invited_by      uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  -- When it was accepted or revoked, and by whom.
  resolved_at     timestamptz,
  resolved_by     uuid        REFERENCES users,
  CHECK ((status = 'pending') = (resolved_at IS NULL))
);
CREATE UNIQUE INDEX invitations_pending ON invitations (organization_id, email) WHERE status = 'pending';
CREATE INDEX invitations_email ON invitations (email) WHERE status = 'pending';
SELECT enable_tenant_isolation('invitations');
GRANT SELECT, INSERT, UPDATE (status, resolved_at, resolved_by) ON invitations TO yoke_app;

CREATE POLICY system_access ON invitations TO yoke_system USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (status, resolved_at, resolved_by) ON invitations TO yoke_system;
CREATE POLICY system_accept ON memberships FOR INSERT TO yoke_system WITH CHECK (true);
GRANT INSERT ON memberships TO yoke_system;

-- Turns every pending invitation of this address into a membership. The caller has to know that the
-- address belongs to the user. Who is a member already keeps their role.
CREATE FUNCTION accept_invitations(p_user_id uuid, p_email citext, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, invitation_id uuid, role text)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH accepted AS (
    UPDATE invitations i SET status = 'accepted', resolved_at = p_now, resolved_by = p_user_id
    WHERE i.status = 'pending' AND i.email = p_email
    RETURNING i.id, i.organization_id, i.role
  ), joined AS (
    INSERT INTO memberships (id, organization_id, user_id, role, created_at)
    SELECT gen_random_uuid(), a.organization_id, p_user_id, a.role, p_now FROM accepted a
    ON CONFLICT (organization_id, user_id) DO NOTHING
  )
  SELECT a.organization_id, a.id, a.role FROM accepted a
$$;

-- Ownership and access, as in 0006.
DO $$
DECLARE
  signature regprocedure;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT yoke_system TO %I', current_user);
  END IF;
  GRANT CREATE ON SCHEMA public TO yoke_system;
  FOR signature IN
    SELECT p.oid FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('accept_invitations')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO yoke_app', signature);
    EXECUTE format('ALTER FUNCTION %s OWNER TO yoke_system', signature);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM yoke_system;
END
$$;
