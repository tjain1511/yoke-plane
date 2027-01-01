-- Messages to an agent whose turn runs, and what a person can do next to its background work (ADR 0051).

-- `joined`: the message went to the agent in the turn that `joined_turn_id` names.
ALTER TABLE turns DROP CONSTRAINT turns_status_check;
ALTER TABLE turns ADD CONSTRAINT turns_status_check CHECK (status IN (
  'queued', 'dispatched', 'running', 'awaiting_approval', 'completed', 'failed', 'interrupted', 'cancelled',
  'joined'
));
ALTER TABLE turns
  ADD COLUMN joined_turn_id uuid,
  -- A person does not want this message to wait until the agent is done.
  ADD COLUMN send_now_at timestamptz,
  -- The runtime has the message. It is the agent's once the turn is `joined`.
  ADD COLUMN join_delivered_at timestamptz,
  -- A person wants the main agent to stop and the rest to go on. Cleared when that has happened.
  ADD COLUMN pause_requested_at timestamptz,
  ADD COLUMN pause_delivered_at timestamptz,
  -- Since when the main agent has done nothing because of that.
  ADD COLUMN stopped_at timestamptz,
  ADD FOREIGN KEY (session_id, joined_turn_id) REFERENCES turns (session_id, id),
  ADD CHECK ((status = 'joined') = (joined_turn_id IS NOT NULL));

-- The subagent or the command that a message is about.
ALTER TABLE messages ADD COLUMN about jsonb;

-- What an agent asks when it wants answers and no permission, and what a person answered.
ALTER TABLE approvals ADD COLUMN questions jsonb, ADD COLUMN answers jsonb;
GRANT UPDATE (answers) ON approvals TO yoke_app;

-- What people write to one subagent. The events of the session show it.
CREATE TABLE activity_messages (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  session_id      uuid        NOT NULL,
  turn_id         uuid        NOT NULL,
  activity_id     text        NOT NULL,
  body            text        NOT NULL,
  sent_by         uuid        NOT NULL REFERENCES users,
  created_at      timestamptz NOT NULL,
  delivered_at    timestamptz,
  FOREIGN KEY (organization_id, session_id) REFERENCES sessions (organization_id, id),
  FOREIGN KEY (turn_id, activity_id) REFERENCES session_activities (turn_id, id)
);
CREATE INDEX activity_messages_due ON activity_messages (session_id) WHERE delivered_at IS NULL;
SELECT enable_tenant_isolation('activity_messages');
GRANT SELECT, INSERT, UPDATE (delivered_at) ON activity_messages TO yoke_app;
