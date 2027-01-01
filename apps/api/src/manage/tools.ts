import { AnswerApproval, CreateSession, Id, PageQuery, PostMessage, SessionListQuery } from '@yoke/contracts';
import { z } from 'zod';

const IdempotencyKey = z
  .string()
  .regex(/^[\x21-\x7e]{1,200}$/)
  .optional()
  .describe('Send the same key again after a failure to be sure that it happens only once.');
const inSession = { sessionId: Id };

/** How long `send_message` waits. Clients may give up earlier unless progress extends their limit. */
export const DEFAULT_WAIT_SECONDS = 50;
const MAX_WAIT_SECONDS = 600;

/** A request to the public API. The tools have no other way to anything. */
export interface ApiRequest {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: object;
  idempotencyKey?: string | undefined;
}

export interface ManageTool {
  name: string;
  description: string;
  input: z.ZodObject;
  readOnly: boolean;
  /** The request it stands for, below `/api/v1/orgs/<slug>`. */
  request: (input: never) => ApiRequest;
}

const tool = <Input extends z.ZodObject>(definition: {
  name: string;
  description: string;
  input: Input;
  readOnly?: boolean;
  request: (input: z.output<Input>) => ApiRequest;
}): ManageTool => ({ readOnly: false, ...definition });

const session = (id: string) => `/sessions/${id}`;

// Images are uploaded with a request of their own, which the tools have not.
const { attachmentIds: _images, ...messageFields } = PostMessage.shape;
export const SendMessage = z.object({
  ...messageFields,
  body: PostMessage.shape.body.min(1),
  ...inSession,
  wait: z
    .boolean()
    .default(true)
    .describe('Whether to answer when the turn ends or needs an approval, instead of at once.'),
  timeoutSeconds: z.number().int().min(1).max(MAX_WAIT_SECONDS).default(DEFAULT_WAIT_SECONDS),
  idempotencyKey: IdempotencyKey,
});

export const MANAGE_TOOLS: readonly ManageTool[] = [
  tool({
    name: 'list_projects',
    description: 'Lists the projects that sessions can be created in.',
    input: z.object({}),
    readOnly: true,
    request: () => ({ method: 'GET', path: '/projects' }),
  }),
  tool({
    name: 'create_session',
    description:
      'Creates a session: a conversation with a coding agent on a machine of its own. With firstMessage the agent starts at once; read its answer with get_messages.',
    input: CreateSession.omit({ attachmentIds: true }).extend({ idempotencyKey: IdempotencyKey }),
    request: ({ idempotencyKey, ...body }) => ({ method: 'POST', path: '/sessions', body, idempotencyKey }),
  }),
  tool({
    name: 'send_message',
    description:
      'Sends a message to the agent of a session. By default waits for the answer. The status awaiting_approval means that somebody has to call answer_approval first.',
    input: SendMessage,
    // `wait` and the like are for the tool itself.
    request: ({ sessionId, body, model, reasoningEffort, permissionMode, idempotencyKey }) => ({
      method: 'POST',
      path: `${session(sessionId)}/messages`,
      body: { body, model, reasoningEffort, permissionMode },
      idempotencyKey,
    }),
  }),
  tool({
    name: 'get_session',
    description: 'Shows a session with its machine and limits.',
    input: z.object(inSession),
    readOnly: true,
    request: ({ sessionId }) => ({ method: 'GET', path: session(sessionId) }),
  }),
  tool({
    name: 'list_sessions',
    description: 'Lists sessions, most recently active first.',
    input: SessionListQuery,
    readOnly: true,
    request: (query) => ({ method: 'GET', path: '/sessions', query }),
  }),
  tool({
    name: 'get_messages',
    description: 'Reads the conversation of a session, oldest first.',
    input: PageQuery.extend(inSession),
    readOnly: true,
    request: ({ sessionId, ...query }) => ({
      method: 'GET',
      path: `${session(sessionId)}/messages`,
      query,
    }),
  }),
  tool({
    name: 'list_pending_approvals',
    description: 'Lists the tool calls of a session that wait for an answer.',
    input: z.object(inSession),
    readOnly: true,
    request: ({ sessionId }) => ({ method: 'GET', path: `${session(sessionId)}/approvals` }),
  }),
  tool({
    name: 'answer_approval',
    description: 'Allows or denies a tool call that waits for an answer. The answer is for this call only.',
    input: z.object({ decision: AnswerApproval.shape.decision, ...inSession, approvalId: Id }),
    request: ({ sessionId, approvalId, decision }) => ({
      method: 'POST',
      path: `${session(sessionId)}/approvals/${approvalId}`,
      body: { decision },
    }),
  }),
  tool({
    name: 'end_session',
    description: 'Ends a session: its machine is destroyed, the conversation stays readable.',
    input: z.object(inSession),
    request: ({ sessionId }) => ({ method: 'POST', path: `${session(sessionId)}/end` }),
  }),
];
