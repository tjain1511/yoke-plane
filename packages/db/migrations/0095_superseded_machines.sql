-- A session that moves to another provider profile gives its machine up at once, and does not wait until
-- the old provider has destroyed it. Set when that happened; the teardown goes on as for any other.
ALTER TABLE session_vms
  ADD COLUMN superseded_at timestamptz,
  ADD CHECK (superseded_at IS NULL OR status IN ('destroying', 'destroyed'));

-- A session never has two machines that it can use. Only one that it gave up may stand beside its own.
DROP INDEX session_vms_one_live;
CREATE UNIQUE INDEX session_vms_one_live ON session_vms (session_id)
  WHERE status NOT IN ('destroyed', 'failed') AND superseded_at IS NULL;
