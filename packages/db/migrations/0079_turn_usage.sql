-- With which account a turn was sent to its machine, and how that account signs in. Copied, so that the past
-- stays right whatever happens to the account. Null: without an account, or from before this column.
ALTER TABLE turns
  ADD COLUMN harness_account_id uuid,
  ADD COLUMN account_mode text CHECK (account_mode IN ('api_key', 'subscription_stored')),
  ADD FOREIGN KEY (organization_id, harness_account_id) REFERENCES harness_accounts (organization_id, id);

-- What a finished turn used of one model. The columns that reports group by are copied, as in
-- usage_records. Turns from before this table have only the counts in turns.usage.
CREATE TABLE turn_model_usage (
  id                  uuid        PRIMARY KEY,
  organization_id     uuid        NOT NULL REFERENCES organizations,
  turn_id             uuid        NOT NULL,
  session_id          uuid        NOT NULL,
  project_id          uuid        NOT NULL,
  user_id             uuid        NOT NULL REFERENCES users,
  harness             text        NOT NULL CHECK (harness IN ('fake', 'claude-code', 'codex', 'antigravity')),
  provider_profile_id uuid        NOT NULL,
  harness_account_id  uuid,
  account_mode        text        CHECK (account_mode IN ('api_key', 'subscription_stored')),
  -- As the harness names it. Null: it did not say.
  model               text        CHECK (length(model) <= 200),
  -- A token is in one of these four. Reasoning is a part of the output.
  input_tokens        bigint      NOT NULL CHECK (input_tokens >= 0),
  cache_read_tokens   bigint      NOT NULL CHECK (cache_read_tokens >= 0),
  cache_write_tokens  bigint      NOT NULL CHECK (cache_write_tokens >= 0),
  output_tokens       bigint      NOT NULL CHECK (output_tokens >= 0),
  reasoning_tokens    bigint      NOT NULL CHECK (reasoning_tokens >= 0),
  -- Millionths of a US dollar, at the price of the time. Money only when account_mode is api_key.
  cost_micros         bigint      CHECK (cost_micros >= 0),
  cost_source         text        NOT NULL CHECK (cost_source IN ('reported', 'computed', 'none')),
  ended_at            timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (turn_id, model),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, provider_profile_id) REFERENCES provider_profiles (organization_id, id),
  FOREIGN KEY (organization_id, harness_account_id) REFERENCES harness_accounts (organization_id, id),
  CHECK ((cost_micros IS NULL) = (cost_source = 'none'))
);
CREATE INDEX turn_model_usage_time ON turn_model_usage (organization_id, ended_at);
CREATE INDEX turn_model_usage_session ON turn_model_usage (session_id);
CREATE INDEX turn_model_usage_account ON turn_model_usage (harness_account_id, ended_at);
SELECT enable_tenant_isolation('turn_model_usage');
GRANT SELECT, INSERT ON turn_model_usage TO yoke_app;
