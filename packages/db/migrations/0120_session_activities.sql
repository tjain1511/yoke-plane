-- What runs in a turn next to its main agent: subagents and commands in the background. The events of the
-- session tell the same story. This is how things are now, without reading all of them.
CREATE TABLE session_activities (
  organization_id   uuid        NOT NULL REFERENCES organizations,
  session_id        uuid        NOT NULL,
  turn_id           uuid        NOT NULL,
  -- Given by the harness, and unique within the turn.
  id                text        NOT NULL,
  status            text        NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  -- The whole activity as clients see it.
  activity          jsonb       NOT NULL,
  updated_at        timestamptz NOT NULL,
  -- Somebody asked for this one to stop, and the runtime was told so.
  stop_requested_at timestamptz,
  stop_delivered_at timestamptz,
  PRIMARY KEY (turn_id, id),
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (session_id, turn_id) REFERENCES turns (session_id, id)
);
CREATE INDEX session_activities_recent ON session_activities (session_id, updated_at DESC);
CREATE INDEX session_activities_running ON session_activities (session_id) WHERE status = 'running';
SELECT enable_tenant_isolation('session_activities');
GRANT SELECT, INSERT, UPDATE (status, activity, updated_at, stop_requested_at, stop_delivered_at)
  ON session_activities TO yoke_app;

-- The activity whose agent asks. Null: the main agent, or it is not known.
ALTER TABLE approvals ADD COLUMN activity_id text;

-- Since when the main agent has answered while something in the background still runs. Null: it works.
ALTER TABLE turns ADD COLUMN waiting_since timestamptz;
-- The runtime was told that another message waits for this turn to end.
ALTER TABLE turns ADD COLUMN finish_delivered_at timestamptz;
