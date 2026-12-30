-- A turn that ended without a final report of its harness: what was reported on the way, so at least that.
ALTER TABLE turn_model_usage ADD COLUMN partial boolean NOT NULL DEFAULT false;
