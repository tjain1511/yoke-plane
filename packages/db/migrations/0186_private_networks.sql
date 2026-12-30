-- Private networks (ADR 0043): a WireGuard server that machines of sessions join. The server knows a fixed
-- set of addresses, each with its own key pair, and a machine borrows one while it is awake.

ALTER TABLE secret_sources DROP CONSTRAINT secret_sources_kind_check;
ALTER TABLE secret_sources ADD CONSTRAINT secret_sources_kind_check
  CHECK (kind IN ('static', 'vault', 'aws_role', 'vpn_wireguard'));

CREATE TABLE network_peers (
  id                uuid        PRIMARY KEY,
  organization_id   uuid        NOT NULL REFERENCES organizations,
  source_id         uuid        NOT NULL,
  address           text        NOT NULL,
  public_key        text        NOT NULL,
  private_secret_id uuid        NOT NULL,
  -- The machine that borrowed it last. It is free again when that machine sleeps or is gone.
  machine_id        uuid,
  created_at        timestamptz NOT NULL,
  removed_at        timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, source_id) REFERENCES secret_sources (organization_id, id),
  FOREIGN KEY (organization_id, private_secret_id) REFERENCES secrets (organization_id, id),
  FOREIGN KEY (organization_id, machine_id) REFERENCES session_vms (organization_id, id)
);
CREATE UNIQUE INDEX network_peers_address ON network_peers (source_id, address) WHERE removed_at IS NULL;
SELECT enable_tenant_isolation('network_peers');
GRANT SELECT, INSERT, UPDATE (machine_id, removed_at) ON network_peers TO yoke_app;

-- How it went when a machine last joined.
CREATE TABLE machine_networks (
  organization_id uuid        NOT NULL REFERENCES organizations,
  machine_id      uuid        NOT NULL,
  source_id       uuid        NOT NULL,
  state           text        NOT NULL CHECK (state IN ('joining', 'connected', 'failed')),
  problem         text,
  address         text,
  routes          jsonb       NOT NULL CHECK (jsonb_typeof(routes) = 'array'),
  changed_at      timestamptz NOT NULL,
  PRIMARY KEY (machine_id, source_id),
  FOREIGN KEY (organization_id, machine_id) REFERENCES session_vms (organization_id, id),
  FOREIGN KEY (organization_id, source_id) REFERENCES secret_sources (organization_id, id),
  CHECK ((state = 'failed') = (problem IS NOT NULL))
);
CREATE INDEX machine_networks_source ON machine_networks (source_id);
SELECT enable_tenant_isolation('machine_networks');
GRANT SELECT, INSERT, UPDATE, DELETE ON machine_networks TO yoke_app;
