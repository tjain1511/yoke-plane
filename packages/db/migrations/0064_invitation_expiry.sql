-- Invitations run out.

ALTER TABLE invitations ADD COLUMN expires_at timestamptz;
-- The default lifetime when this was added, also for those that are still pending.
UPDATE invitations SET expires_at = created_at + interval '14 days';
ALTER TABLE invitations
  ALTER COLUMN expires_at SET NOT NULL,
  ADD CHECK (expires_at > created_at),
  -- A pending invitation past `expires_at` has expired, whatever its row says. The row is changed only
  -- when the address is invited again, which `invitations_pending` would refuse otherwise.
  DROP CONSTRAINT invitations_status_check,
  ADD CONSTRAINT invitations_status_check CHECK (status IN ('pending', 'accepted', 'revoked', 'expired'));

-- As in 0042, without the invitations that have expired. Keeps its owner and its grants.
CREATE OR REPLACE FUNCTION accept_invitations(p_user_id uuid, p_email citext, p_now timestamptz)
  RETURNS TABLE (organization_id uuid, invitation_id uuid, role text)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH accepted AS (
    UPDATE invitations i SET status = 'accepted', resolved_at = p_now, resolved_by = p_user_id
    WHERE i.status = 'pending' AND i.email = p_email AND i.expires_at > p_now
    RETURNING i.id, i.organization_id, i.role
  ), joined AS (
    INSERT INTO memberships (id, organization_id, user_id, role, created_at)
    SELECT gen_random_uuid(), a.organization_id, p_user_id, a.role, p_now FROM accepted a
    ON CONFLICT (organization_id, user_id) DO NOTHING
  )
  SELECT a.organization_id, a.id, a.role FROM accepted a
$$;
