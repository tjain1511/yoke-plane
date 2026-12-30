-- The newest that is known about the plan behind a subscription, from what its harness reports during turns.
-- The history is in the turn.limits events of the sessions.
CREATE TABLE harness_account_limits (
  account_id      uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  plan            text        CHECK (length(plan) <= 100),
  -- LimitWindow of the contracts, each with observedAt.
  windows         jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(windows) = 'array'),
  -- When a report last came, and the turn it came with.
  observed_at     timestamptz,
  observed_turn_id uuid       REFERENCES turns,
  -- The last turn that a limit ended, and LimitHit of the contracts.
  hit_at          timestamptz,
  hit_turn_id     uuid        REFERENCES turns,
  hit             jsonb,
  FOREIGN KEY (organization_id, account_id) REFERENCES harness_accounts (organization_id, id),
  CHECK ((observed_at IS NULL) = (observed_turn_id IS NULL)),
  CHECK ((hit_at IS NULL) = (hit_turn_id IS NULL) AND (hit_at IS NULL) = (hit IS NULL))
);
SELECT enable_tenant_isolation('harness_account_limits');
GRANT SELECT, INSERT, UPDATE ON harness_account_limits TO yoke_app;
