-- The desktop of a machine as a kind of access (ADR 0040). Like a terminal it has no port. What the person
-- may do with it is a part of the grant, because the machine is told once.
ALTER TABLE access_grants
  DROP CONSTRAINT access_grants_kind_check,
  DROP CONSTRAINT access_grants_port_check,
  ADD CONSTRAINT access_grants_kind_check CHECK (kind IN ('terminal', 'port', 'page', 'desktop')),
  ADD CONSTRAINT access_grants_port_check CHECK ((kind IN ('terminal', 'desktop')) = (target_port IS NULL)),
  ADD COLUMN view_only boolean NOT NULL DEFAULT false,
  ADD COLUMN clipboard boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT access_grants_desktop_check
    CHECK (kind = 'desktop' OR NOT (view_only OR clipboard)),
  -- Who only watches does not get what somebody else copies.
  ADD CONSTRAINT access_grants_watching_check CHECK (NOT (view_only AND clipboard));
