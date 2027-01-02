import * as contracts from '@yoke/contracts';
import { ErrorCode, type TokenScope } from '@yoke/contracts';
import { z } from 'zod';
import { STATUS } from './http/errors.ts';

type JsonSchema = Record<string, unknown>;

export interface Operation {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** Below `/api/v1`. */
  path: string;
  summary: string;
  /** The scope an API token needs. Null: tokens cannot do this. */
  scope: TokenScope | null;
  query?: z.ZodObject;
  /** A schema, or the bytes of an image. */
  body?: z.ZodType | 'image';
  /** What a success answers: a schema, a list of one, an event stream, an image, a file, the way to a page, or nothing. */
  answer: z.ZodType | { listOf: z.ZodType } | 'events' | 'image' | 'file' | 'redirect' | null;
  status?: number;
  /** `required`: refused without an `Idempotency-Key` header. */
  idempotencyKey?: 'required';
}

const c = contracts;
const ORG = '/orgs/{orgSlug}';
const SESSION = `${ORG}/sessions/{sessionId}`;

/**
 * The public API. What administers people, settings, providers and credentials is left out: tokens
 * cannot do it. A test checks that each of these is a route.
 */
export const OPERATIONS: readonly Operation[] = [
  { method: 'get', path: '/me', summary: 'Who the credential belongs to', scope: 'org.read', answer: c.Me },
  {
    method: 'get',
    path: '/orgs',
    summary: 'Organizations the credential works in',
    scope: 'org.read',
    answer: { listOf: c.Organization },
  },
  {
    method: 'get',
    path: `${ORG}/projects`,
    summary: 'List projects',
    scope: 'project.read',
    answer: { listOf: c.Project },
  },
  {
    method: 'get',
    path: `${ORG}/projects/{projectId}`,
    summary: 'Get a project',
    scope: 'project.read',
    answer: c.Project,
  },
  {
    method: 'get',
    path: `${ORG}/harnesses`,
    summary: 'Harnesses and the accounts the caller can use',
    scope: 'project.read',
    answer: { listOf: c.HarnessView },
  },
  {
    method: 'get',
    path: `${ORG}/harness-models`,
    summary: 'Models and permission modes of the enabled harnesses, and which the caller may choose',
    scope: 'project.read',
    query: c.HarnessModelsQuery,
    answer: { listOf: c.HarnessModelsView },
  },
  {
    method: 'get',
    path: `${ORG}/session-defaults`,
    summary: 'Limits that a new session would get',
    scope: 'settings.read',
    query: c.SessionDefaultsQuery,
    answer: c.SessionDefaults,
  },

  {
    method: 'get',
    path: `${ORG}/sessions`,
    summary: 'List sessions, most recently active first',
    scope: 'session.read_own',
    query: c.SessionListQuery,
    answer: { listOf: c.SessionListItem },
  },
  {
    method: 'post',
    path: `${ORG}/sessions`,
    summary: 'Create a session, with a first message if given',
    scope: 'session.create',
    body: c.CreateSession,
    answer: c.Session,
    status: 201,
    idempotencyKey: 'required',
  },
  { method: 'get', path: SESSION, summary: 'Get a session', scope: 'session.read_own', answer: c.Session },
  {
    method: 'patch',
    path: SESSION,
    summary: 'Rename, archive or reopen a session, or choose the model and mode of its next turns',
    scope: 'session.message',
    body: c.UpdateSession,
    answer: c.Session,
  },
  {
    method: 'put',
    path: `${SESSION}/pin`,
    summary: 'Keep a session at the top of your own list',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'delete',
    path: `${SESSION}/pin`,
    summary: 'No longer keep it there',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'put',
    path: `${SESSION}/seen`,
    summary: 'Say that you have seen the session as it is now',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'post',
    path: `${SESSION}/end`,
    summary: 'Archive a session and destroy its machine',
    scope: 'session.end',
    answer: c.Session,
    status: 202,
  },
  {
    method: 'delete',
    path: SESSION,
    summary: 'Delete a session for good, with its machine, its messages and its files',
    scope: 'session.delete',
    answer: c.SessionsDeleting,
    status: 202,
  },
  {
    method: 'post',
    path: `${ORG}/sessions/delete`,
    summary: 'Delete several sessions for good. Each is for itself, and the answer says which were refused',
    scope: 'session.delete',
    body: c.DeleteSessions,
    answer: c.SessionsDeleting,
    status: 202,
  },
  {
    method: 'get',
    path: `${ORG}/session-deletions`,
    summary: 'How many deletions still wait for a machine to be destroyed',
    scope: 'session.read_own',
    query: c.SessionDeletionsQuery,
    answer: c.SessionDeletions,
  },
  {
    method: 'post',
    path: `${SESSION}/move`,
    summary: 'Continue a session at another provider profile, without the files of its machine',
    scope: 'session.message',
    body: c.MoveSession,
    answer: c.Session,
    status: 202,
    idempotencyKey: 'required',
  },
  {
    method: 'post',
    path: `${SESSION}/machine/wake`,
    summary: 'Wake the paused machine of a session without a message, or start a new one when asked to',
    scope: 'session.message',
    body: c.WakeMachine,
    answer: c.Session,
    status: 202,
    idempotencyKey: 'required',
  },
  {
    method: 'post',
    path: `${SESSION}/machine/pause`,
    summary: 'Pause the machine of a session now, with its files',
    scope: 'session.message',
    answer: c.Session,
    status: 202,
  },
  {
    method: 'post',
    path: `${SESSION}/clear`,
    summary: 'Let the agent start over without what was said. Files and messages stay',
    scope: 'session.message',
    answer: c.ConversationCleared,
    idempotencyKey: 'required',
  },
  {
    method: 'get',
    path: `${SESSION}/messages`,
    summary: 'Read the conversation, oldest first',
    scope: 'session.read_own',
    query: c.PageQuery,
    answer: { listOf: c.Message },
  },
  {
    method: 'post',
    path: `${SESSION}/messages`,
    summary: 'Send a message, which starts a turn',
    scope: 'session.message',
    body: c.PostMessage,
    answer: c.PostMessageAccepted,
    status: 202,
    idempotencyKey: 'required',
  },
  {
    method: 'post',
    path: `${ORG}/attachments`,
    summary: 'Upload an image, to send it with a message. One that is not sent is deleted after a day',
    scope: 'session.message',
    query: c.UploadQuery,
    body: 'image',
    answer: c.Attachment,
    status: 201,
  },
  {
    method: 'delete',
    path: `${ORG}/attachments/{attachmentId}`,
    summary: 'Delete an image that was not sent',
    scope: 'session.message',
    answer: null,
    status: 204,
  },
  {
    method: 'get',
    path: `${SESSION}/attachments/{attachmentId}`,
    summary: 'Get an image of a message',
    scope: 'session.read_own',
    answer: 'image',
  },
  {
    method: 'get',
    path: `${SESSION}/events`,
    summary: 'Stream what happens in a session (server-sent events)',
    scope: 'session.read_own',
    answer: 'events',
  },
  {
    method: 'get',
    path: `${SESSION}/turns/{turnId}`,
    summary: 'Get a turn, with the model and mode it uses',
    scope: 'session.read_own',
    answer: c.TurnView,
  },
  {
    method: 'get',
    path: `${SESSION}/usage`,
    summary: 'Tokens that a session used, and what they cost',
    scope: 'session.read_own',
    answer: c.SessionUsage,
  },
  {
    method: 'get',
    path: `${SESSION}/approvals`,
    summary: 'List tool calls that wait for an answer',
    scope: 'session.read_own',
    answer: { listOf: c.Approval },
  },
  {
    method: 'post',
    path: `${SESSION}/approvals/{approvalId}`,
    summary: 'Allow or deny a tool call',
    scope: 'approval.answer',
    body: c.AnswerApproval,
    answer: c.Approval,
  },
  {
    method: 'post',
    path: `${SESSION}/turns/{turnId}/interrupt`,
    summary: 'Stop a turn, or only its main agent',
    scope: 'session.message',
    body: c.InterruptTurn,
    answer: c.TurnView,
    status: 202,
  },
  {
    method: 'post',
    path: `${SESSION}/turns/{turnId}/activities/{activityId}/stop`,
    summary: 'Stop one subagent or background command of a turn',
    scope: 'session.message',
    answer: c.Activity,
    status: 202,
  },
  {
    method: 'post',
    path: `${SESSION}/turns/{turnId}/activities/stop`,
    summary: 'Stop every subagent and background command of a turn that can be stopped',
    scope: 'session.message',
    answer: { listOf: c.Activity },
    status: 202,
  },
  {
    method: 'post',
    path: `${SESSION}/turns/{turnId}/activities/{activityId}/messages`,
    summary: 'Write to one subagent, where the harness allows it',
    scope: 'session.message',
    body: c.PostActivityMessage,
    answer: c.Activity,
    status: 202,
  },
  {
    method: 'post',
    path: `${SESSION}/turns/{turnId}/send-now`,
    summary: 'Let the agent read a waiting message in the turn that runs',
    scope: 'session.message',
    answer: c.TurnView,
    status: 202,
  },
  {
    method: 'get',
    path: `${SESSION}/turns/{turnId}/activities/{activityId}/output`,
    summary: 'Get the end of what a background command has written, from the running machine',
    scope: 'session.read_own',
    query: c.ActivityOutputQuery,
    answer: c.ActivityOutput,
  },
  {
    method: 'get',
    path: `${SESSION}/processes`,
    summary: 'List what the harness left running on the machine, whether it still knows of it or not',
    scope: 'session.read_own',
    answer: { listOf: c.BackgroundProcess },
  },
  {
    method: 'post',
    path: `${SESSION}/processes/{processId}/stop`,
    summary: 'End a process that the harness started, with everything that it started',
    scope: 'session.message',
    answer: null,
    status: 204,
  },
  {
    method: 'get',
    path: `${SESSION}/machine-servers`,
    summary: 'List the MCP servers that the harness has in its own configuration on the machine',
    scope: 'session.read_own',
    answer: c.MachineServersView,
  },
  {
    method: 'post',
    path: `${SESSION}/machine-servers/remove`,
    summary: 'Remove an MCP server that somebody added on the machine, with its sign-in',
    scope: 'connector.use',
    body: c.RemoveMachineServer,
    answer: null,
    status: 204,
  },
  {
    method: 'put',
    path: `${SESSION}/repository-servers`,
    summary: 'Enable MCP servers that a repository names for the session, or take that back',
    scope: 'connector.use',
    body: c.PutRepositoryServers,
    answer: null,
    status: 204,
  },
  {
    method: 'get',
    path: `${SESSION}/connectors`,
    summary: 'List the connectors of a session',
    scope: 'session.read_own',
    answer: { listOf: c.SessionConnectorView },
  },
  {
    method: 'put',
    path: `${SESSION}/connectors`,
    summary: 'Choose the connectors of a session',
    scope: 'connector.use',
    body: c.PutSessionConnectors,
    answer: { listOf: c.SessionConnectorView },
  },
  {
    method: 'get',
    path: `${SESSION}/skills`,
    summary: 'List the skills of a session',
    scope: 'session.read_own',
    answer: { listOf: c.SessionSkillView },
  },
  {
    method: 'put',
    path: `${SESSION}/skills`,
    summary: 'Choose the skills of a session, from its next turn on',
    scope: 'skill.use',
    body: c.PutSessionSkills,
    answer: { listOf: c.SessionSkillView },
  },
  {
    method: 'get',
    path: `${SESSION}/plugins`,
    summary: 'List the plugins of a session',
    scope: 'session.read_own',
    answer: { listOf: c.SessionPluginView },
  },
  {
    method: 'put',
    path: `${SESSION}/plugins`,
    summary: 'Choose the plugins of a session, from its next turn on',
    scope: 'plugin.use',
    body: c.PutSessionPlugins,
    answer: { listOf: c.SessionPluginView },
  },
  {
    method: 'post',
    path: `${SESSION}/pages`,
    summary: 'Open a port of the machine as a page',
    scope: null,
    body: c.OpenPage,
    answer: c.AccessGrant,
    status: 201,
  },
  {
    method: 'patch',
    path: `${SESSION}/pages/{grantId}`,
    summary: 'Show a page to everybody who has its address, or only to those who may open it themselves',
    scope: null,
    body: c.ChangePage,
    answer: c.AccessGrant,
  },
  {
    method: 'get',
    path: '/pages/{name}',
    summary: 'Go to a page, after a sign-in if that is needed. Answers with HTML when it cannot be seen',
    scope: null,
    answer: 'redirect',
    status: 303,
  },
  {
    method: 'post',
    path: `${SESSION}/ssh`,
    summary:
      'Let SSH programs of the caller reach the machine, with a user name that is a secret. Refused where only SSH keys are allowed',
    scope: null,
    answer: c.SshOpened,
    status: 201,
  },
  {
    method: 'delete',
    path: `${SESSION}/ssh`,
    summary: 'End all SSH access to the session that the caller may end, and cut its connections',
    scope: null,
    answer: c.SshEnded,
  },
  {
    method: 'get',
    path: '/me/ssh-keys',
    summary: 'List the SSH keys of the caller',
    scope: null,
    answer: c.SshKeyList,
  },
  {
    method: 'post',
    path: '/me/ssh-keys',
    summary: 'Add a public key, with which SSH opens the sessions of the caller',
    scope: null,
    body: c.AddSshKey,
    answer: c.SshKey,
    status: 201,
  },
  {
    method: 'delete',
    path: '/me/ssh-keys/{keyId}',
    summary: 'Remove an SSH key and cut who is logged in with it',
    scope: null,
    answer: null,
  },
  {
    method: 'post',
    path: `${SESSION}/repositories`,
    summary: 'Add a repository to an open session. A running machine clones it at once',
    scope: 'repository.change',
    body: c.SessionRepositoryInput,
    answer: c.SessionRepository,
    status: 201,
    idempotencyKey: 'required',
  },
  {
    method: 'delete',
    path: `${SESSION}/repositories/{repositoryId}`,
    summary: 'Take a repository out of a session, and delete its files when asked to',
    scope: 'repository.change',
    query: c.RemoveRepositoryQuery,
    answer: c.RepositoryRemoval,
  },
  {
    method: 'get',
    path: `${SESSION}/repository`,
    summary: 'What a session changed in a repository, and its pull request',
    scope: 'session.read_own',
    query: c.SessionRepositoryQuery,
    answer: c.SessionRepositoryView,
  },
  {
    method: 'post',
    path: `${SESSION}/repository/operations`,
    summary: 'Ask the machine to look at the changes, show those of a file, commit, push, or clone again',
    scope: 'repository.change',
    body: c.RepositoryAction,
    query: c.SessionRepositoryQuery,
    answer: c.RepositoryOperation,
    status: 202,
    idempotencyKey: 'required',
  },
  {
    method: 'get',
    path: `${SESSION}/repository/operations/{operationId}`,
    summary: 'Get what came of it. Ask again while `outcome` is null',
    scope: 'session.read_own',
    answer: c.RepositoryOperation,
  },
  {
    method: 'post',
    path: `${SESSION}/repository/pull-request`,
    summary: 'Open a pull request from the pushed branch, unless there is an open one',
    scope: 'repository.change',
    body: c.PullRequestText,
    query: c.SessionRepositoryQuery,
    answer: c.SessionRepositoryView,
  },
  {
    method: 'post',
    path: `${SESSION}/repository/pull-request/refresh`,
    summary: 'Ask the git host how the pull request stands',
    scope: 'repository.change',
    query: c.SessionRepositoryQuery,
    answer: c.SessionRepositoryView,
  },
  {
    method: 'post',
    path: `${SESSION}/workspace/query`,
    summary: 'Ask the running machine about its files or its history, and wait for the answer',
    scope: null,
    body: c.WorkspaceQuery,
    answer: c.WorkspaceAnswer,
  },
  {
    method: 'get',
    path: `${SESSION}/workspace/file`,
    summary: 'Get a file from the running machine',
    scope: null,
    query: c.FileContentQuery,
    answer: 'file',
  },
  {
    method: 'post',
    path: `${SESSION}/previews`,
    summary: 'Get an address that shows an HTML or SVG file apart from the product, for some minutes',
    scope: null,
    body: c.PreviewTarget,
    answer: c.Preview,
  },
  {
    method: 'get',
    path: `${SESSION}/outputs`,
    summary: 'What a session produced: branches, commits, artifacts and images. Also after its machine',
    scope: 'session.read_own',
    answer: c.SessionOutputs,
  },
  {
    method: 'get',
    path: `${SESSION}/artifacts/{artifactId}`,
    summary: 'Get a file that the session produced',
    scope: 'session.read_own',
    query: c.ArtifactContentQuery,
    answer: 'file',
  },
  {
    method: 'delete',
    path: `${SESSION}/artifacts/{artifactId}`,
    summary: 'Delete a file that the session produced',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'get',
    path: `${ORG}/harness-accounts`,
    summary: 'List harness accounts that a session can use',
    scope: 'harness_account.use',
    answer: { listOf: c.HarnessAccountView },
  },
  {
    method: 'get',
    path: `${ORG}/harness-accounts/limits`,
    summary: 'How much of their plan subscriptions have used, as last reported',
    scope: 'harness_account.use',
    query: c.AccountLimitsQuery,
    answer: { listOf: c.AccountLimits },
  },
  {
    method: 'post',
    path: `${ORG}/harness-accounts/{accountId}/limits/refresh`,
    summary: 'Ask the vendor how much of its plan a subscription has used, at most once a minute',
    scope: 'harness_account.use',
    answer: c.RefreshedLimits,
  },
  {
    method: 'get',
    path: `${ORG}/git/hosts`,
    summary: 'Git hosts, and how sessions may use their repositories',
    scope: 'git_account.use',
    answer: { listOf: c.GitHostView },
  },
  {
    method: 'get',
    path: `${ORG}/git/accounts`,
    summary: 'List the git accounts that the caller connected',
    scope: 'git_account.use',
    query: c.GitAccountListQuery,
    answer: { listOf: c.GitAccountView },
  },
  {
    method: 'post',
    path: `${ORG}/git/accounts/{gitAccountId}/check`,
    summary: 'Try a git account at its host: what its token lacks, and what it reaches',
    scope: 'git_account.use',
    body: c.CheckGitAccount,
    answer: c.GitAccountCheck,
  },
  {
    method: 'post',
    path: `${ORG}/git/resolve`,
    summary: 'Find the repository, account and branch for an address in any usual form',
    scope: 'git_account.use',
    body: c.ResolveGitAddress,
    answer: c.ResolvedGitAddress,
  },
  {
    method: 'get',
    path: `${ORG}/git/accounts/{gitAccountId}/repositories`,
    summary: 'Find repositories that a git account reaches, the last pushed first',
    scope: 'git_account.use',
    query: c.GitRepositoryQuery,
    answer: c.GitRepositoryList,
  },
  {
    method: 'get',
    path: `${ORG}/git/accounts/{gitAccountId}/branches`,
    summary: 'Find branches of a repository',
    scope: 'git_account.use',
    query: c.GitBranchQuery,
    answer: { listOf: c.GitBranch },
  },
  {
    method: 'get',
    path: `${ORG}/connectors`,
    summary: 'List connectors that a session can use',
    scope: 'connector.use',
    answer: { listOf: c.ConnectorView },
  },
  {
    method: 'get',
    path: `${ORG}/skills`,
    summary: 'List skills that a session can use',
    scope: 'skill.use',
    query: c.SkillListQuery,
    answer: { listOf: c.SkillView },
  },
  {
    method: 'get',
    path: `${ORG}/plugins`,
    summary: 'List plugins that a session can use',
    scope: 'plugin.use',
    query: c.PluginListQuery,
    answer: c.PluginList,
  },
  {
    method: 'get',
    path: `${ORG}/provider-profiles`,
    summary: 'List provider profiles',
    scope: 'project.read',
    answer: { listOf: c.ProviderProfileView },
  },
  {
    method: 'get',
    path: `${ORG}/provider-regions`,
    summary: 'List regions of the providers, the nearest to the platform first',
    scope: 'project.read',
    answer: { listOf: c.ProviderRegion },
  },
  {
    method: 'get',
    path: `${ORG}/audit`,
    summary: 'Read the audit log, newest first',
    scope: 'audit.read',
    query: c.PageQuery,
    answer: { listOf: c.AuditEntry },
  },
  {
    method: 'get',
    path: `${ORG}/usage`,
    summary: 'Machine time and tokens used, and what they cost',
    scope: 'usage.read',
    query: c.UsageQuery,
    answer: c.UsageReport,
  },
  {
    method: 'get',
    path: `${ORG}/harness-account-pools`,
    summary: 'List pools of harness accounts',
    scope: 'harness_account.use',
    answer: { listOf: c.AccountPoolView },
  },
  {
    method: 'get',
    path: `${ORG}/harness-account-pools/{poolId}`,
    summary: 'Get a pool',
    scope: 'harness_account.use',
    answer: c.AccountPoolView,
  },

  {
    method: 'post',
    path: `${ORG}/harness-account-pools`,
    summary: 'Create a pool',
    scope: null,
    body: c.CreateAccountPool,
    answer: c.AccountPoolView,
    status: 201,
    idempotencyKey: 'required',
  },
  {
    method: 'patch',
    path: `${ORG}/harness-account-pools/{poolId}`,
    summary: 'Change a pool',
    scope: null,
    body: c.UpdateAccountPool,
    answer: c.AccountPoolView,
  },
  {
    method: 'delete',
    path: `${ORG}/harness-account-pools/{poolId}`,
    summary: 'Remove a pool',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'get',
    path: `${ORG}/tokens`,
    summary: "List the organization's tokens",
    scope: null,
    answer: { listOf: c.ApiTokenView },
  },
  {
    method: 'post',
    path: `${ORG}/tokens`,
    summary: 'Create a service token',
    scope: null,
    body: c.CreateServiceToken,
    answer: c.CreatedApiToken,
    status: 201,
  },
  {
    method: 'delete',
    path: `${ORG}/tokens/{tokenId}`,
    summary: 'Revoke a token',
    scope: null,
    answer: c.ApiTokenView,
  },
  {
    method: 'get',
    path: '/me/tokens',
    summary: "List the caller's own tokens",
    scope: null,
    answer: { listOf: c.ApiTokenView },
  },
  {
    method: 'post',
    path: '/me/tokens',
    summary: 'Create a personal token',
    scope: null,
    body: c.CreatePersonalToken,
    answer: c.CreatedApiToken,
    status: 201,
  },
  {
    method: 'delete',
    path: '/me/tokens/{tokenId}',
    summary: 'Revoke a personal token',
    scope: null,
    answer: c.ApiTokenView,
  },
  {
    method: 'get',
    path: `${ORG}/webhooks`,
    summary: 'List inbound webhooks',
    scope: null,
    answer: { listOf: c.WebhookEndpointView },
  },
  {
    method: 'post',
    path: `${ORG}/webhooks`,
    summary: 'Create an inbound webhook',
    scope: null,
    body: c.CreateWebhookEndpoint,
    answer: c.CreatedWebhookEndpoint,
    status: 201,
  },
  {
    method: 'get',
    path: `${ORG}/webhooks/{endpointId}`,
    summary: 'Get an inbound webhook',
    scope: null,
    answer: c.WebhookEndpointView,
  },
  {
    method: 'patch',
    path: `${ORG}/webhooks/{endpointId}`,
    summary: 'Change an inbound webhook',
    scope: null,
    body: c.UpdateWebhookEndpoint,
    answer: c.WebhookEndpointView,
  },
  {
    method: 'delete',
    path: `${ORG}/webhooks/{endpointId}`,
    summary: 'Remove an inbound webhook',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'post',
    path: `${ORG}/webhooks/{endpointId}/rotate-secret`,
    summary: 'Replace the signing secret',
    scope: null,
    body: c.RotateWebhookSecret,
    answer: c.CreatedWebhookEndpoint,
  },
  {
    method: 'get',
    path: `${ORG}/webhooks/{endpointId}/deliveries`,
    summary: 'List what was received',
    scope: null,
    query: c.DeliveryListQuery,
    answer: { listOf: c.WebhookDeliveryView },
  },
  {
    method: 'get',
    path: `${ORG}/subscriptions`,
    summary: 'List event subscriptions',
    scope: null,
    answer: { listOf: c.EventSubscriptionView },
  },
  {
    method: 'post',
    path: `${ORG}/subscriptions`,
    summary: 'Subscribe to events',
    scope: null,
    body: c.CreateEventSubscription,
    answer: c.CreatedEventSubscription,
    status: 201,
  },
  {
    method: 'get',
    path: `${ORG}/subscriptions/{subscriptionId}`,
    summary: 'Get a subscription',
    scope: null,
    answer: c.EventSubscriptionView,
  },
  {
    method: 'patch',
    path: `${ORG}/subscriptions/{subscriptionId}`,
    summary: 'Change a subscription',
    scope: null,
    body: c.UpdateEventSubscription,
    answer: c.EventSubscriptionView,
  },
  {
    method: 'delete',
    path: `${ORG}/subscriptions/{subscriptionId}`,
    summary: 'Remove a subscription',
    scope: null,
    answer: null,
    status: 204,
  },
  {
    method: 'get',
    path: `${ORG}/subscriptions/{subscriptionId}/deliveries`,
    summary: 'List what was sent',
    scope: null,
    query: c.DeliveryListQuery,
    answer: { listOf: c.EventDeliveryView },
  },
  {
    method: 'post',
    path: `${ORG}/subscriptions/{subscriptionId}/deliveries/{deliveryId}/redeliver`,
    summary: 'Send an event again',
    scope: null,
    answer: c.EventDeliveryView,
    status: 202,
  },
];

const REF = '#/components/schemas/';

const omit = (schema: JsonSchema, ...names: string[]): JsonSchema =>
  Object.fromEntries(Object.entries(schema).filter(([name]) => !names.includes(name)));

/** Every named contract as JSON Schema, in the form it is sent (`input`) or answered in (`output`). */
function namedSchemas(io: 'input' | 'output') {
  const names = z.registry<{ id: string }>();
  const byName = new Map<string, z.ZodType>();
  for (const [name, value] of Object.entries(contracts)) {
    if (!(value instanceof z.ZodType) || names.has(value)) continue;
    names.add(value, { id: name });
    byName.set(name, value);
  }
  const { schemas } = z.toJSONSchema(names, { io, unrepresentable: 'any', uri: (id) => `${REF}${id}` });
  const nameOf = new Map([...byName].map(([name, schema]) => [schema, name]));
  return { schemas: schemas as Record<string, JsonSchema>, nameOf };
}

const refsIn = (value: unknown): string[] =>
  [...JSON.stringify(value).matchAll(/"\$ref":"#\/components\/schemas\/(\w+)"/g)].map(
    ([, name = '']) => name,
  );

function build(): JsonSchema {
  const forms = { input: namedSchemas('input'), output: namedSchemas('output') };
  const components: Record<string, JsonSchema> = {};
  /** Refers to a contract, and copies it and all it refers to into the document. */
  const use = (schema: z.ZodType, io: 'input' | 'output'): JsonSchema => {
    const { schemas, nameOf } = forms[io];
    const copy = (name: string) => {
      if (components[name]) return;
      const definition = omit(schemas[name] ?? {}, '$schema', '$id');
      components[name] = definition;
      for (const other of refsIn(definition)) copy(other);
    };
    const name = nameOf.get(schema);
    if (name === undefined)
      throw new Error('the public API uses a schema that @yoke/contracts does not export');
    copy(name);
    return { $ref: `${REF}${name}` };
  };
  const json = (schema: JsonSchema) => ({ 'application/json': { schema } });
  const image = Object.fromEntries(c.ImageMediaType.options.map((type) => [type, {}]));

  const paths: Record<string, Record<string, JsonSchema>> = {};
  for (const operation of OPERATIONS) {
    const { method, path, summary, scope, query, body, answer, status = 200 } = operation;
    const inPath = [...path.matchAll(/\{(\w+)\}/g)].map(([, name = '']) => ({
      name,
      in: 'path',
      required: true,
      schema: name === 'orgSlug' ? use(c.Slug, 'input') : { type: 'string', format: 'uuid' },
    }));
    const { properties = {}, required = [] } = query
      ? (z.toJSONSchema(query, { io: 'input', unrepresentable: 'any' }) as {
          properties?: Record<string, JsonSchema>;
          required?: string[];
        })
      : {};
    const inQuery = Object.entries(properties).map(([name, schema]) => ({
      name,
      in: 'query',
      required: required.includes(name),
      schema,
    }));
    const headers = [
      ...(operation.idempotencyKey
        ? [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              schema: { type: 'string', maxLength: 200 },
            },
          ]
        : []),
      ...(answer === 'events'
        ? [{ name: 'Last-Event-ID', in: 'header', required: false, schema: { type: 'string' } }]
        : []),
    ];
    const content =
      answer === null || answer === 'redirect'
        ? undefined
        : answer === 'events'
          ? { 'text/event-stream': { schema: use(c.SessionEvent, 'output') } }
          : answer === 'image' || answer === 'file'
            ? answer === 'image'
              ? image
              : { 'application/octet-stream': {} }
            : answer instanceof z.ZodType
              ? json(use(answer, 'output'))
              : json({
                  type: 'object',
                  required: ['items', 'nextCursor'],
                  properties: {
                    items: { type: 'array', items: use(answer.listOf, 'output') },
                    nextCursor: { type: ['string', 'null'] },
                  },
                });
    (paths[`/api/v1${path}`] ??= {})[method] = {
      summary,
      description:
        scope === null ? 'Not available to API tokens: needs a signed-in browser.' : `Scope: \`${scope}\`.`,
      security: scope === null ? [{ browser: [] }] : [{ token: [] }, { browser: [] }],
      parameters: [...inPath, ...inQuery, ...headers],
      ...(body && {
        requestBody: { required: true, content: body === 'image' ? image : json(use(body, 'input')) },
      }),
      responses: {
        [status]: {
          description: 'Success',
          ...(content && { content }),
          ...(answer === 'redirect' && {
            headers: { Location: { required: true, schema: { type: 'string', format: 'uri' } } },
          }),
        },
        default: { $ref: '#/components/responses/Error' },
      },
    };
  }
  const codes = ErrorCode.options.map((code) => `\`${code}\` (${String(STATUS[code])})`).join(', ');
  return {
    openapi: '3.1.0',
    info: {
      title: 'Yoke Plane API',
      version: '1',
      description:
        'Sessions with coding agents on machines of their own. Requests need an API token as `Authorization: Bearer`.',
    },
    paths,
    components: {
      securitySchemes: {
        token: { type: 'http', scheme: 'bearer' },
        browser: { type: 'apiKey', in: 'cookie', name: 'yoke_session' },
      },
      responses: {
        Error: {
          description: `Every failure has this form. Codes: ${codes}. With 429, \`Retry-After\` says when to try again if that is known.`,
          content: json(use(c.ErrorEnvelope, 'output')),
        },
      },
      schemas: components,
    },
  };
}

let document: JsonSchema | undefined;
/** The OpenAPI 3.1 document of the public API, made from the contracts. */
export const openApiDocument = (): JsonSchema => (document ??= build());
