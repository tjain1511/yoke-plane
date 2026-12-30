-- AWS IAM Identity Center (ADR 0042): a person signs in at AWS for a connection, and sessions get keys for
-- the account and permission set that were chosen for it.
ALTER TABLE secret_sources DROP CONSTRAINT secret_sources_kind_check;
ALTER TABLE secret_sources ADD CONSTRAINT secret_sources_kind_check
  CHECK (kind IN ('static', 'vault', 'aws_role', 'aws_sso', 'vpn_wireguard'));

-- The one login of a connection. Another one replaces it, with an ID of its own.
CREATE TABLE aws_sign_ins (
  id               uuid        PRIMARY KEY,
  organization_id  uuid        NOT NULL REFERENCES organizations,
  source_id        uuid        NOT NULL,
  -- Whose login it is.
  user_id          uuid        NOT NULL REFERENCES users,
  status           text        NOT NULL CHECK (status IN ('pending', 'signed_in', 'ended')),
  -- The code that AWS waits for, then the tokens. Revoked when the login ends.
  secret_id        uuid        NOT NULL,
  -- Only while pending.
  user_code        text,
  verification_uri text,
  -- Of the code while pending, then of the access token.
  expires_at       timestamptz NOT NULL,
  poll_seconds     integer     NOT NULL,
  -- AWS is not asked about the code, or for a new token, before this. Also keeps two processes from doing
  -- it at the same time.
  next_ask_at      timestamptz NOT NULL,
  problem          text,
  created_at       timestamptz NOT NULL,
  signed_in_at     timestamptz,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, source_id),
  FOREIGN KEY (organization_id, source_id) REFERENCES secret_sources (organization_id, id),
  FOREIGN KEY (organization_id, secret_id) REFERENCES secrets (organization_id, id),
  CHECK ((status = 'pending') = (user_code IS NOT NULL AND verification_uri IS NOT NULL)),
  CHECK ((status = 'ended') = (problem IS NOT NULL))
);
SELECT enable_tenant_isolation('aws_sign_ins');
GRANT SELECT, INSERT, UPDATE, DELETE ON aws_sign_ins TO yoke_app;
