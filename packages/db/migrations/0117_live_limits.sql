-- Limits also come from the vendor, when somebody opens them (ADR 0029). A report without a turn is such an answer.
ALTER TABLE harness_account_limits DROP CONSTRAINT harness_account_limits_check;
ALTER TABLE harness_account_limits ADD CONSTRAINT harness_account_limits_observed_check
  CHECK (observed_turn_id IS NULL OR observed_at IS NOT NULL);
-- When the vendor was last asked, and why that gave no numbers: a LiveLimitsOutcome of the contracts.
ALTER TABLE harness_account_limits ADD COLUMN asked_at timestamptz;
ALTER TABLE harness_account_limits ADD COLUMN ask_failure text
  CHECK (ask_failure IN ('login_refused', 'unavailable'));
