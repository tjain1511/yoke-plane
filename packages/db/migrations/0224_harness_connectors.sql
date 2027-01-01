-- Connectors that the vendor's own program in a session connects to, instead of the gateway (ADR 0053).

-- Those programs, by harness. Null: the gateway connects.
ALTER TABLE connectors ADD COLUMN harnesses jsonb,
  ADD CONSTRAINT connectors_harnesses_check
    CHECK (harnesses IS NULL OR (transport = 'http' AND auth IN ('none', 'oauth') AND credential_mode = 'per_user'));

-- How a person is signed in to such a connector for all their sessions of one harness. The secret is what the
-- vendor's program keeps of it. A row goes when the sign-in, the connector or the membership does.
CREATE TABLE connector_harness_sign_ins (
  organization_id uuid        NOT NULL REFERENCES organizations,
  connector_id    uuid        NOT NULL,
  user_id         uuid        NOT NULL REFERENCES users,
  harness         text        NOT NULL,
  secret_id       uuid        NOT NULL,
  -- Of the secret. Goes up with every sign-in and renewal, and never down.
  version         integer     NOT NULL CHECK (version > 0),
  signed_in_at    timestamptz NOT NULL,
  -- When what is in the secret ends. Null: not known.
  expires_at      timestamptz,
  renewed_at      timestamptz,
  -- Somebody renews it until then. Nobody else may: a server can end a sign-in that is renewed twice.
  renewing_until  timestamptz,
  -- The server ended it. The person has to sign in again.
  ended_at        timestamptz,
  PRIMARY KEY (connector_id, user_id, harness),
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id)
);
SELECT enable_tenant_isolation('connector_harness_sign_ins');
GRANT SELECT, INSERT, UPDATE, DELETE ON connector_harness_sign_ins TO yoke_app;

-- Such a sign-in that waits for its person, in the sign-in service under the same ID. Nothing of it is a
-- secret. Deleted when it ends, however it ends.
CREATE TABLE connector_harness_sign_in_starts (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  connector_id    uuid        NOT NULL,
  user_id         uuid        NOT NULL REFERENCES users,
  harness         text        NOT NULL,
  expires_at      timestamptz NOT NULL,
  -- One at a time. Another one takes its place.
  UNIQUE (connector_id, user_id, harness),
  FOREIGN KEY (organization_id, connector_id) REFERENCES connectors (organization_id, id)
);
SELECT enable_tenant_isolation('connector_harness_sign_in_starts');
GRANT SELECT, INSERT, DELETE ON connector_harness_sign_in_starts TO yoke_app;
