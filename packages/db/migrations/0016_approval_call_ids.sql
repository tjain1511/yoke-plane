-- Approvals name the tool call they are about. Stored events hold approvals as they were sent, so
-- those from before get the same field. Everything that is appended from now on has it already.

-- Also the owner of a table is subject to its policies, and this has to reach every organization.
ALTER TABLE events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE approvals NO FORCE ROW LEVEL SECURITY;

UPDATE events SET payload = jsonb_set(payload, '{approval,callId}', to_jsonb(approvals.call_id))
FROM approvals
WHERE events.type IN ('approval.required', 'approval.resolved')
  AND events.organization_id = approvals.organization_id
  AND approvals.id = (events.payload #>> '{approval,id}')::uuid
  AND events.payload #> '{approval,callId}' IS NULL;

ALTER TABLE events FORCE ROW LEVEL SECURITY;
ALTER TABLE approvals FORCE ROW LEVEL SECURITY;
