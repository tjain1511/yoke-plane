import { createHmac, randomUUID } from 'node:crypto';
import {
  type CreatedApiToken,
  type CreatedWebhookEndpoint,
  type SshKey,
  type SshKeyList,
  TokenScope,
} from '@yoke/contracts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  createConnectorSignIn,
  createGitConnect,
  createWebSession,
  hashToken,
  newId,
  newToken,
  withTenant,
} from '@yoke/db';
import { dumpOrganization, populateTenant, type TestTenant } from '@yoke/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startTestApi, type TestApi, TestBrowser } from '../testing/api.ts';
import { pathOf, type ResourceIds, resourceIds } from '../testing/resources.ts';
import { newSshKey } from '../testing/ssh-key.ts';

// Rollout gate 1, over HTTP: whoever knows the IDs of another organization still gets nothing.

interface Probe {
  /** For path parameters that are not the foreign ones. */
  params?: Partial<ResourceIds> & { host?: string; version?: string; processId?: string; harness?: string };
  query?: string;
  body?: object;
  /** Names nothing of the other organization, or only filters by it: may succeed. */
  allowed?: true;
}
/** `them`: IDs of the other organization. `us`: the caller's own. */
type Case = (them: ResourceIds, us: ResourceIds) => Probe[];

const plain: Case = () => [{}];
const open: Case = () => [{ allowed: true }];
const session = { harness: 'fake' };
const github = { host: 'github' };
const skill = { from: 'written', name: 'probe', content: { description: 'Probe', instructions: 'x' } };
const plugin = {
  ...{ from: 'upload', name: 'probe' },
  upload: { files: [{ path: 'commands/go.md', content: 'R28u' }] },
};
const webhook = { name: 'Probe', harness: 'fake', promptTemplate: 'x' };
const variables = { type: 'environment', variables: { PROBE: 'value' } };
const settings = (scopeId: string) => ({
  scope: 'project',
  scopeId,
  changes: [{ key: 'session.idleTimeoutSeconds', value: 60 }],
});

/** One entry per route below `/api/v1/orgs/:orgSlug`. A new route has to be added here. */
const CASES: Record<string, Case> = {
  'GET /projects': open,
  'POST /projects': () => [{ body: { slug: 'probe', name: 'Probe' }, allowed: true }],
  'GET /projects/:projectId': plain,

  'GET /provider-profiles': open,
  'GET /provider-regions': open,
  'GET /provider-profiles/:profileId': plain,
  'POST /provider-profiles': () => [{ body: { kind: 'local', name: 'Probe' }, allowed: true }],
  'PATCH /provider-profiles/:profileId': () => [{ body: { name: 'Probe' } }, { body: { note: 'Probe' } }],
  'POST /provider-profiles/:profileId/versions': () => [{ body: { config: {} } }],
  'POST /provider-profiles/:profileId/validate': () => [{ body: {} }],
  'POST /provider-profiles/:profileId/enable': () => [{ body: {} }],
  'POST /provider-profiles/:profileId/disable': () => [{ body: {} }],
  'DELETE /provider-profiles/:profileId': plain,
  'POST /provider-profiles/:profileId/remove-now': plain,

  'GET /harnesses': open,
  'GET /harness-models': (them) => [{ query: `projectId=${them.projectId}` }],
  'GET /harness-accounts': open,
  'GET /harness-accounts/limits': () => [{ allowed: true }, { query: 'owner=all', allowed: true }],
  'POST /harness-accounts': () => [
    {
      body: { harness: 'fake', mode: 'api_key', label: 'Probe', scope: 'organization', credential: 'probe' },
      allowed: true,
    },
  ],
  'POST /harness-accounts/:accountId/rotate': () => [{ body: { credential: 'probe' } }],
  'POST /harness-accounts/:accountId/limits/refresh': plain,
  'DELETE /harness-accounts/:accountId': plain,

  'POST /harness-sign-ins': (them) => [{ body: { accountId: them.accountId } }],
  'POST /harness-sign-ins/:signInId': () => [{ body: { code: 'probe' } }],
  'DELETE /harness-sign-ins/:signInId': plain,

  'GET /git/hosts': open,
  'GET /git/apps/:host': () => [{ params: github, allowed: true }],
  'PUT /git/apps/:host': () => [
    { params: github, body: { slug: 'probe', clientId: 'probe', clientSecret: 'probe' }, allowed: true },
  ],
  'DELETE /git/apps/:host': () => [{ params: github, allowed: true }],
  'GET /git/accounts': () => [{ query: 'owner=all', allowed: true }],
  // Refused before the host is asked, because it is not a token of the right kind.
  'POST /git/accounts': () => [{ body: { token: 'probe' } }],
  'POST /git/accounts/oauth/start': open,
  'DELETE /git/accounts/:gitAccountId': plain,
  'POST /git/accounts/:gitAccountId/check': plain,
  'POST /git/resolve': (them) => [{ body: { address: 'acme/web', accountId: them.gitAccountId } }],
  'GET /git/accounts/:gitAccountId/repositories': plain,
  'GET /git/accounts/:gitAccountId/branches': () => [{ query: 'repository=acme/web' }],

  'GET /connectors': open,
  'GET /connectors/:connectorId': plain,
  'POST /connectors': () => [
    {
      body: {
        name: 'probe',
        displayName: 'Probe',
        scope: 'organization',
        transport: 'http',
        url: 'https://mcp.test/',
        auth: 'none',
      },
      allowed: true,
    },
  ],
  'PATCH /connectors/:connectorId': () => [{ body: { displayName: 'Probe' } }],
  'DELETE /connectors/:connectorId': plain,
  'PUT /connectors/:connectorId/credential': () => [{ body: { credential: 'probe' } }],
  'DELETE /connectors/:connectorId/credential': plain,
  'PUT /connectors/:connectorId/tool-rules': () => [
    { body: { level: 'connector', tool: 't', effect: 'allow' } },
    { body: { level: 'user', tool: 't', effect: 'allow' } },
  ],
  'POST /connectors/:connectorId/refresh': plain,
  'POST /connectors/:connectorId/harness-sign-ins': () => [{ body: { harness: 'fake' } }],
  'POST /connectors/:connectorId/harness-sign-ins/:signInId': () => [
    { body: { returnAddress: 'http://localhost:1/callback?code=probe' } },
  ],
  'DELETE /connectors/:connectorId/harness-sign-ins/:signInId': plain,
  'DELETE /connectors/:connectorId/harnesses/:harness/sign-in': () => [{ params: { harness: 'fake' } }],
  // Nothing of an organization is in the answer.
  'POST /connector-address-checks': () => [{ body: { url: 'https://mcp.invalid/' }, allowed: true }],
  'GET /sessions/:sessionId/connectors': plain,
  'PUT /sessions/:sessionId/connectors': (them, us) => [
    { body: { connectorIds: [] } },
    { params: { sessionId: us.sessionId }, body: { connectorIds: [them.connectorId] } },
  ],
  'GET /skills': (them) => [{ allowed: true }, { query: `projectId=${them.projectId}`, allowed: true }],
  'GET /skills/templates': open,
  'POST /skills': (them) => [
    { body: { ...skill, scope: 'organization' }, allowed: true },
    { body: { ...skill, scope: 'project', projectId: them.projectId } },
  ],
  'POST /skills/look': (them) => [
    { body: { ...github, fullName: 'acme/skills', accountId: them.gitAccountId } },
  ],
  'POST /skills/read': () => [{ body: { files: [{ path: 'a', content: '' }] }, allowed: true }],
  'GET /skills/:skillId': plain,
  'PATCH /skills/:skillId': () => [{ body: { status: 'disabled' } }],
  'PUT /skills/:skillId/content': () => [{ body: { basedOn: 1, content: skill.content } }],
  'POST /skills/:skillId/refresh': plain,
  'DELETE /skills/:skillId': plain,
  'GET /skills/:skillId/versions': plain,
  'GET /skills/:skillId/versions/:version': () => [{ params: { version: '1' } }],
  'GET /plugins': (them) => [{ allowed: true }, { query: `projectId=${them.projectId}`, allowed: true }],
  'POST /plugins': (them) => [
    { body: { ...plugin, scope: 'organization' }, allowed: true },
    { body: { ...plugin, scope: 'project', projectId: them.projectId } },
  ],
  'POST /plugins/look': (them) => [
    { body: { ...github, fullName: 'acme/plugins', accountId: them.gitAccountId } },
  ],
  'POST /plugins/read': () => [{ body: plugin.upload, allowed: true }],
  'GET /plugins/:pluginId': plain,
  'GET /plugins/:pluginId/file': () => [{ query: 'path=commands/go.md' }],
  'PATCH /plugins/:pluginId': () => [{ body: { status: 'disabled' } }],
  'POST /plugins/:pluginId/look': plain,
  'POST /plugins/:pluginId/refresh': () => [{ body: { commit: '0'.repeat(40) } }],
  'DELETE /plugins/:pluginId': plain,
  'GET /plugins/:pluginId/versions': plain,
  'GET /sessions/:sessionId/plugins': plain,
  'PUT /sessions/:sessionId/plugins': (them, us) => [
    { body: { pluginIds: [] } },
    { params: { sessionId: us.sessionId }, body: { pluginIds: [them.pluginId] } },
  ],
  'GET /sessions/:sessionId/skills': plain,
  'PUT /sessions/:sessionId/skills': (them, us) => [
    { body: { skillIds: [] } },
    { params: { sessionId: us.sessionId }, body: { skillIds: [them.skillId] } },
  ],
  'PUT /connectors/:connectorId/oauth': () => [{ body: { client: null, scopes: [] } }],
  'POST /connectors/:connectorId/oauth/start': plain,

  'GET /secret-sources': open,
  'POST /secret-sources': (them) => [
    {
      body: {
        name: 'Probe',
        projectId: them.projectId,
        config: { kind: 'static' },
        credential: { value: 'v' },
      },
    },
  ],
  'GET /secret-sources/:sourceId': plain,
  'PATCH /secret-sources/:sourceId': () => [{ body: { status: 'disabled' } }],
  'PUT /secret-sources/:sourceId/configuration': () => [
    { body: { config: { kind: 'static' }, credential: { value: 'v' } } },
  ],
  'POST /secret-sources/:sourceId/validate': plain,
  'GET /secret-sources/:sourceId/peers': plain,
  'POST /secret-sources/:sourceId/aws-sign-in': plain,
  'POST /secret-sources/:sourceId/aws-sign-in/check': plain,
  'DELETE /secret-sources/:sourceId/aws-sign-in': plain,
  'GET /secret-sources/:sourceId/aws-accounts': plain,
  'GET /secret-sources/:sourceId/aws-accounts/:accountId/roles': plain,
  'DELETE /secret-sources/:sourceId': plain,
  'GET /secret-bindings': (them) => [
    { allowed: true },
    { query: `projectId=${them.projectId}`, allowed: true },
  ],
  'POST /secret-bindings': (them, us) => [
    { body: { sourceId: them.sourceId, mode: 'optional', delivery: variables } },
    {
      body: {
        sourceId: us.sourceId,
        projectId: them.projectId,
        mode: 'optional',
        delivery: variables,
      },
    },
  ],
  'DELETE /secret-bindings/:bindingId': plain,
  'GET /sessions/:sessionId/secret-bindings': plain,
  'GET /sessions/:sessionId/networks': plain,
  'POST /sessions/:sessionId/networks/join': plain,
  'PUT /sessions/:sessionId/secret-bindings': (them, us) => [
    { body: { bindingIds: [] } },
    { params: { sessionId: us.sessionId }, body: { bindingIds: [them.bindingId] } },
  ],

  'GET /sessions': (them) => [
    { query: 'owner=all', allowed: true },
    { query: `owner=all&projectId=${them.projectId}`, allowed: true },
  ],
  'POST /sessions': (them, us) => [
    { body: { ...session, projectId: them.projectId } },
    { body: { ...session, projectId: us.projectId, providerProfileId: them.profileId } },
    { body: { ...session, projectId: us.projectId, harnessAccountId: them.accountId } },
    {
      body: {
        ...session,
        projectId: us.projectId,
        repository: { fullName: 'acme/web', accountId: them.gitAccountId },
      },
    },
    { body: { ...session, projectId: us.projectId, harnessAccountPoolId: them.poolId } },
    { body: { ...session, projectId: us.projectId, connectorIds: [them.connectorId] } },
    { body: { ...session, projectId: us.projectId, skillIds: [them.skillId] } },
    { body: { ...session, projectId: us.projectId, pluginIds: [them.pluginId] } },
    { body: { ...session, projectId: us.projectId, secretBindingIds: [them.bindingId] } },
  ],
  'GET /sessions/:sessionId': plain,
  'PATCH /sessions/:sessionId': () => [{ body: { title: 'Probe' } }, { body: { status: 'archived' } }],
  'POST /sessions/:sessionId/end': plain,
  'DELETE /sessions/:sessionId': plain,
  // Answers for each whether it was found. Its own test shows that nothing of others is.
  'POST /sessions/delete': (them) => [{ body: { sessionIds: [them.sessionId] }, allowed: true }],
  'GET /session-deletions': open,
  'POST /sessions/:sessionId/move': (them, us) => [
    { body: { providerProfileId: us.profileId } },
    { params: { sessionId: us.sessionId }, body: { providerProfileId: them.profileId } },
  ],
  'POST /sessions/:sessionId/machine/wake': () => [{ body: {} }, { body: { startNew: true } }],
  'POST /sessions/:sessionId/machine/pause': plain,
  'POST /sessions/:sessionId/clear': plain,
  'GET /session-defaults': (them) => [{ query: `projectId=${them.projectId}` }],
  'GET /sessions/:sessionId/messages': plain,
  'POST /sessions/:sessionId/messages': (them, us) => [
    { body: { body: 'probe' } },
    { params: { sessionId: us.sessionId }, body: { body: 'probe', attachmentIds: [them.attachmentId] } },
  ],
  'POST /attachments': (them) => [{ query: `projectId=${them.projectId}`, body: {} }],
  'DELETE /attachments/:attachmentId': plain,
  'GET /sessions/:sessionId/attachments/:attachmentId': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'GET /sessions/:sessionId/approvals': plain,
  'POST /sessions/:sessionId/approvals/:approvalId': (_them, us) => [
    { body: { decision: 'allow' } },
    { params: { sessionId: us.sessionId }, body: { decision: 'allow' } },
  ],
  'GET /sessions/:sessionId/turns/:turnId': (_them, us) => [{}, { params: { sessionId: us.sessionId } }],
  'POST /sessions/:sessionId/turns/:turnId/interrupt': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'POST /sessions/:sessionId/turns/:turnId/activities/:activityId/stop': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'POST /sessions/:sessionId/turns/:turnId/activities/stop': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'POST /sessions/:sessionId/turns/:turnId/activities/:activityId/messages': (_them, us) => [
    { body: { body: 'x' } },
    { params: { sessionId: us.sessionId }, body: { body: 'x' } },
  ],
  'POST /sessions/:sessionId/turns/:turnId/send-now': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'GET /sessions/:sessionId/turns/:turnId/activities/:activityId/output': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'GET /sessions/:sessionId/processes': plain,
  'POST /sessions/:sessionId/processes/:processId/stop': () => [{ params: { processId: '1-1' } }],
  'GET /sessions/:sessionId/machine-servers': plain,
  'GET /sessions/:sessionId/machine-sign-ins': plain,
  'POST /sessions/:sessionId/machine-sign-ins': () => [
    { body: { name: 'probe', url: 'https://mcp.test/', place: 'harness' } },
  ],
  'POST /sessions/:sessionId/machine-servers/remove': () => [{ body: { name: 'probe', origin: 'user' } }],
  'PUT /sessions/:sessionId/repository-servers': () => [
    { body: { digests: ['0'.repeat(64)], enabled: true } },
    { body: { digests: ['0'.repeat(64)], enabled: false } },
  ],
  'GET /sessions/:sessionId/access': plain,
  'POST /sessions/:sessionId/access': () => [
    { body: { kind: 'terminal' } },
    { body: { kind: 'port', port: 3000 } },
  ],
  'GET /sessions/:sessionId/access/:grantId': (_them, us) => [{}, { params: { sessionId: us.sessionId } }],
  'DELETE /sessions/:sessionId/access/:grantId': (_them, us) => [{}, { params: { sessionId: us.sessionId } }],
  'POST /sessions/:sessionId/pages': () => [{ body: { port: 3000 } }],
  'PATCH /sessions/:sessionId/pages/:grantId': (_them, us) => [
    { body: { public: true } },
    { params: { sessionId: us.sessionId }, body: { public: true } },
  ],
  'POST /sessions/:sessionId/ssh': plain,
  'DELETE /sessions/:sessionId/ssh': plain,
  'POST /sessions/:sessionId/repositories': () => [{ body: { url: 'https://github.com/acme/web' } }],
  'DELETE /sessions/:sessionId/repositories/:repositoryId': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'GET /sessions/:sessionId/repository': (them, us) => [
    {},
    { params: { sessionId: us.sessionId }, query: `repositoryId=${them.repositoryId}` },
  ],
  'POST /sessions/:sessionId/repository/operations': () => [
    { body: { kind: 'refresh' } },
    { body: { kind: 'commit', message: 'probe' } },
  ],
  'GET /sessions/:sessionId/repository/operations/:operationId': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'POST /sessions/:sessionId/repository/pull-request': () => [{ body: { title: 'Probe', body: '' } }],
  'POST /sessions/:sessionId/repository/pull-request/refresh': plain,
  'POST /sessions/:sessionId/workspace/query': () => [
    { body: { kind: 'overview' } },
    { body: { kind: 'file', path: 'README.md' } },
  ],
  'GET /sessions/:sessionId/workspace/file': () => [
    { query: 'path=README.md' },
    { query: 'path=README.md&download=1' },
  ],
  'POST /sessions/:sessionId/previews': (them, us) => [
    { body: { kind: 'file', path: 'index.html' } },
    { body: { kind: 'artifact', artifactId: them.artifactId } },
    { params: { sessionId: us.sessionId }, body: { kind: 'artifact', artifactId: them.artifactId } },
  ],
  'GET /sessions/:sessionId/previews/open': (them, us) => [
    { query: 'path=index.html' },
    { query: `artifactId=${them.artifactId}` },
    { params: { sessionId: us.sessionId }, query: `artifactId=${them.artifactId}` },
  ],
  'GET /sessions/:sessionId/outputs': plain,
  'GET /sessions/:sessionId/artifacts/:artifactId': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
    { params: { sessionId: us.sessionId }, query: 'download=1' },
  ],
  'DELETE /sessions/:sessionId/artifacts/:artifactId': (_them, us) => [
    {},
    { params: { sessionId: us.sessionId } },
  ],
  'PUT /sessions/:sessionId/pin': plain,
  'DELETE /sessions/:sessionId/pin': plain,
  'PUT /sessions/:sessionId/seen': plain,
  'GET /sessions/:sessionId/timeline': plain,
  'GET /sessions/:sessionId/usage': plain,
  'GET /sessions/:sessionId/events': plain,

  'GET /audit': open,
  'GET /settings': (them) => [
    { allowed: true },
    { query: `projectId=${them.projectId}` },
    { query: `sessionId=${them.sessionId}` },
  ],
  'POST /settings/preview': (them) => [{ body: settings(them.projectId) }],
  'PUT /settings': (them) => [{ body: settings(them.projectId) }],
  'GET /settings/history': (them) => [
    { allowed: true },
    { query: `scope=project&scopeId=${them.projectId}`, allowed: true },
  ],
  'POST /settings/rollback/preview': (them) => [{ body: { entryId: them.settingsEntryId } }],
  'POST /settings/rollback': (them) => [{ body: { entryId: them.settingsEntryId } }],
  'GET /usage': () => [
    { query: 'owner=all&groupBy=user', allowed: true },
    { query: 'owner=all&groupBy=project', allowed: true },
    { query: 'owner=all&groupBy=profile', allowed: true },
  ],

  'GET /members': open,
  'PATCH /members/:userId': () => [{ body: { role: 'viewer' } }],
  'DELETE /members/:userId': plain,
  'GET /invitations': open,
  'POST /invitations': () => [{ body: { email: 'probe@example.test' }, allowed: true }],
  'DELETE /invitations/:invitationId': plain,

  'GET /tokens': open,
  'POST /tokens': (them) => [
    { body: { name: 'Probe', role: 'member', scopes: ['session.create'], projectId: them.projectId } },
  ],
  'DELETE /tokens/:tokenId': plain,

  'GET /harness-account-pools': open,
  'GET /harness-account-pools/:poolId': plain,
  'POST /harness-account-pools': (them) => [
    { body: { name: 'Probe', harness: 'fake', accountIds: [them.accountId] } },
  ],
  'PATCH /harness-account-pools/:poolId': (them, us) => [
    { body: { name: 'Probe' } },
    { params: { poolId: us.poolId }, body: { accountIds: [them.accountId] } },
  ],
  'DELETE /harness-account-pools/:poolId': plain,

  'GET /webhooks': open,
  'GET /webhooks/:endpointId': plain,
  'POST /webhooks': (them, us) => [
    { body: { ...webhook, projectId: them.projectId } },
    { body: { ...webhook, projectId: us.projectId, providerProfileId: them.profileId } },
    { body: { ...webhook, projectId: us.projectId, harnessAccountId: them.accountId } },
    { body: { ...webhook, projectId: us.projectId, harnessAccountPoolId: them.poolId } },
    { body: { ...webhook, projectId: us.projectId, connectorIds: [them.connectorId] } },
    {
      body: {
        ...webhook,
        projectId: us.projectId,
        repository: { fullName: 'acme/web', accountId: them.gitAccountId },
      },
    },
  ],
  'PATCH /webhooks/:endpointId': (them, us) => [
    { body: { name: 'Probe' } },
    { params: { endpointId: us.endpointId }, body: { providerProfileId: them.profileId } },
    { params: { endpointId: us.endpointId }, body: { connectorIds: [them.connectorId] } },
    {
      params: { endpointId: us.endpointId },
      body: { harnessAccountPoolId: null, harnessAccountId: them.accountId },
    },
    { params: { endpointId: us.endpointId }, body: { harnessAccountPoolId: them.poolId } },
  ],
  'POST /webhooks/:endpointId/rotate-secret': () => [{ body: {} }],
  'DELETE /webhooks/:endpointId': plain,
  'GET /webhooks/:endpointId/deliveries': plain,

  'GET /subscriptions': open,
  'GET /subscriptions/:subscriptionId': plain,
  'POST /subscriptions': (them) => [
    {
      body: {
        name: 'Probe',
        url: 'https://receiver.test/',
        eventTypes: ['turn.completed'],
        projectId: them.projectId,
      },
    },
  ],
  'PATCH /subscriptions/:subscriptionId': (them, us) => [
    { body: { enabled: false } },
    { params: { subscriptionId: us.subscriptionId }, body: { projectId: them.projectId } },
  ],
  'DELETE /subscriptions/:subscriptionId': plain,
  'GET /subscriptions/:subscriptionId/deliveries': plain,
  'POST /subscriptions/:subscriptionId/deliveries/:deliveryId/redeliver': (_them, us) => [
    {},
    { params: { subscriptionId: us.subscriptionId } },
  ],
};

/** Routes outside an organization's prefix. Those that can reach one have a test of their own below. */
const OUTSIDE: Record<string, 'no tenant data' | 'tested below'> = {
  'GET /healthz': 'no tenant data',
  'GET /readyz': 'no tenant data',
  'GET /api/v1/openapi.json': 'no tenant data',
  'GET /api/v1/identity/.well-known/openid-configuration': 'no tenant data',
  // The public half of the key of the installation.
  'GET /api/v1/identity/keys': 'no tenant data',
  'GET /auth/login': 'no tenant data',
  'GET /auth/callback': 'no tenant data',
  'POST /auth/logout': 'no tenant data',
  'GET /mcp/v1/manage': 'no tenant data',
  'DELETE /mcp/v1/manage': 'no tenant data',
  // Only numbers, and only for the operator. The worker's secrets gate reads them.
  'GET /metrics': 'no tenant data',
  // Whether a page is open that has this name, for the proxy, which does not pass the path on.
  'GET /internal/ports/certificate': 'no tenant data',
  'POST /mcp/v1/manage': 'tested below',
  'GET /api/v1/me': 'tested below',
  'GET /api/v1/orgs': 'tested below',
  'POST /api/v1/me/active-org': 'tested below',
  'GET /api/v1/me/tokens': 'tested below',
  'POST /api/v1/me/tokens': 'tested below',
  'DELETE /api/v1/me/tokens/:tokenId': 'tested below',
  'GET /api/v1/me/ssh-keys': 'tested below',
  'POST /api/v1/me/ssh-keys': 'tested below',
  'DELETE /api/v1/me/ssh-keys/:keyId': 'tested below',
  'GET /api/v1/pages/:name': 'tested below',
  'GET /api/v1/platform/settings': 'tested below',
  'POST /api/v1/platform/settings/preview': 'tested below',
  'PUT /api/v1/platform/settings': 'tested below',
  'GET /api/v1/platform/settings/history': 'tested below',
  'POST /api/v1/platform/settings/rollback/preview': 'tested below',
  'POST /api/v1/platform/settings/rollback': 'tested below',
  'POST /hooks/v1/:endpointId': 'tested below',
  'GET /oauth/connectors/callback': 'tested below',
  'GET /oauth/git/callback': 'tested below',
};

const PREFIX = '/api/v1/orgs/:orgSlug';

let api: TestApi;
/** An admin of globex who is in no other organization. */
let stranger: TestBrowser;
/** An admin of both. */
let both: TestBrowser;
let strangerId: string;
let acme: ResourceIds;
let globex: ResourceIds;
/** Nothing has these. */
let unknown: ResourceIds;
/** Every ID in acme's rows that is not globex's too. */
let foreign: Set<string>;
let globexToken: string;

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

const dump = (organizationId: string) => dumpOrganization(api.db.owner, organizationId);

const memberToken = async (organization: TestTenant, scopes: readonly string[]) => {
  const answer = await both.post<CreatedApiToken>('/api/v1/me/tokens', {
    organizationId: organization.organizationId,
    name: 'Gate',
    scopes,
  });
  expect(answer.status).toBe(201);
  return answer.body.token;
};

beforeAll(async () => {
  api = await startTestApi({
    env: {
      YOKE_API_TOKEN_RATE_PER_MINUTE: '100000',
      YOKE_API_ORGANIZATION_RATE_PER_MINUTE: '100000',
      YOKE_PORTS_URL: 'http://ports.localhost:8080',
    },
  });
  const { owner } = api.db;
  strangerId = newId();
  await owner
    .insertInto('users')
    .values({ id: strangerId, email: 'stranger@example.test', display_name: 'stranger' })
    .execute();
  await owner
    .insertInto('memberships')
    .values({
      id: newId(),
      organization_id: api.globex.organizationId,
      user_id: strangerId,
      role: 'admin',
    })
    .execute();
  await owner
    .updateTable('memberships')
    .set({ role: 'admin' })
    .where('organization_id', '=', api.globex.organizationId)
    .execute();
  await populateTenant(api.db.app, api.acme, api.clock.now());
  await populateTenant(api.db.app, { ...api.globex, userId: strangerId, role: 'admin' }, api.clock.now());
  const { id: acmeOnly } = await owner
    .selectFrom('users')
    .select('id')
    .where('email', '=', 'member@example.test')
    .executeTakeFirstOrThrow();
  acme = await resourceIds(api, api.acme.organizationId, acmeOnly);
  globex = await resourceIds(api, api.globex.organizationId, strangerId);
  unknown = Object.fromEntries(Object.keys(acme).map((name) => [name, randomUUID()])) as ResourceIds;

  const { token } = await createWebSession(api.db.app, {
    userId: strangerId,
    activeOrganizationId: api.globex.organizationId,
    expiresAt: new Date(api.clock.now().getTime() + 3_600_000),
  });
  stranger = await new TestBrowser(api.url, `yoke_session=${token}`).loadCsrf();
  both = await api.browser('admin@example.test');
  globexToken = await memberToken(api.globex, TokenScope.options);

  const ours = new Set(JSON.stringify(await dump(api.globex.organizationId)).match(UUID));
  const theirs = JSON.stringify(await dump(api.acme.organizationId)).match(UUID) ?? [];
  foreign = new Set(theirs.filter((id) => !ours.has(id)));
  expect(foreign.size).toBeGreaterThan(40);
});
afterAll(() => api.close());

interface Outcome {
  status: number;
  body: string;
}
async function send(
  caller: TestBrowser,
  route: string,
  orgSlug: string,
  ids: ResourceIds,
  { params, query, body }: Probe,
): Promise<Outcome> {
  const [method = '', path = ''] = route.split(' ');
  const base = `/api/v1/orgs/${orgSlug}${pathOf(path, { ...ids, ...params })}`;
  const url = query === undefined ? base : `${base}?${query}`;
  const response = await caller.fetch(method, url, body, { 'idempotency-key': randomUUID() });
  return { status: response.status, body: await response.text() };
}
/** The same answer to two questions that differ in the IDs they name. */
const withoutIds = ({ status, body }: Outcome) => ({ status, body: body.replace(UUID, '<id>') });
const leaked = (body: string) => (body.match(UUID) ?? []).filter((id) => foreign.has(id));

describe('gate 1: tenant isolation over HTTP', () => {
  it('has a case for every route of the api', () => {
    const inside: string[] = [];
    const outside: string[] = [];
    for (const { method, url } of api.routes) {
      // Fastify answers HEAD with the handler of GET.
      if (method === 'HEAD') continue;
      if (url.startsWith(PREFIX)) inside.push(`${method} ${url.slice(PREFIX.length)}`);
      else outside.push(`${method} ${url}`);
    }
    expect(inside.sort()).toEqual(Object.keys(CASES).sort());
    expect(outside.sort()).toEqual(Object.keys(OUTSIDE).sort());
  });

  // First, because the audit log of globex later names what its members asked for in vain.
  it("shows nothing of acme's in any list of globex", async () => {
    const callers = { stranger, 'admin of both': both, 'token of globex': api.program(globexToken) };
    for (const [who, caller] of Object.entries(callers)) {
      for (const [route, probes] of Object.entries(CASES)) {
        for (const probe of route.startsWith('GET') ? probes(acme, globex) : []) {
          if (!probe.allowed) continue;
          const answer = await send(caller, route, 'globex', acme, probe);
          expect(leaked(answer.body), `${who}: ${route}`).toEqual([]);
          if (caller !== callers['token of globex']) expect(answer.status, `${who}: ${route}`).toBe(200);
        }
      }
    }
  });

  it('answers 404 to a member of another organization on every route, and changes nothing', async () => {
    const before = await dump(api.acme.organizationId);
    const program = api.program(globexToken);
    for (const [route, probes] of Object.entries(CASES)) {
      // As a member of acme would ask: with acme's own IDs everywhere.
      for (const probe of probes(acme, acme)) {
        const { status, body } = await send(stranger, route, 'acme', acme, probe);
        expect({ status, body: JSON.parse(body) as unknown }, route).toEqual({
          status: 404,
          body: { error: { code: 'not_found', message: 'organization not found' } },
        });
        // Some routes refuse tokens before they look at anything: 403, whatever the organization.
        const answer = await send(program, route, 'acme', acme, probe);
        expect([403, 404], route).toContain(answer.status);
        expect(answer, route).toEqual(await send(program, route, 'nowhere', unknown, probe));
      }
    }
    expect(await dump(api.acme.organizationId)).toEqual(before);
  });

  it("does not find acme's resources through globex, and changes nothing of acme", async () => {
    const before = await dump(api.acme.organizationId);
    const callers = { stranger, 'admin of both': both, 'token of globex': api.program(globexToken) };
    for (const [who, caller] of Object.entries(callers)) {
      for (const [route, probes] of Object.entries(CASES)) {
        const control = probes(unknown, globex);
        for (const [index, probe] of probes(acme, globex).entries()) {
          if (probe.allowed) continue;
          const what = `${who}: ${route} #${String(index)}`;
          const answer = await send(caller, route, 'globex', acme, probe);
          const names = route.includes(':') && probe.params === undefined;
          if (names && caller !== callers['token of globex']) expect(answer.status, what).toBe(404);
          expect(answer.status, `${what}: ${answer.body}`).toBeGreaterThanOrEqual(400);
          expect(answer.status, `${what}: ${answer.body}`).toBeLessThan(500);
          // It looks exactly like something that does not exist at all.
          const nothing = await send(caller, route, 'globex', unknown, control[index] ?? {});
          expect(withoutIds(answer), what).toEqual(withoutIds(nothing));
        }
      }
    }
    expect(await dump(api.acme.organizationId)).toEqual(before);
  });

  it('keeps acme out of what is not below an organization', async () => {
    const before = await dump(api.acme.organizationId);
    const program = api.program(globexToken);
    for (const caller of [stranger, program]) {
      for (const path of ['/api/v1/me', '/api/v1/orgs']) {
        const { status, body } = await caller.get<unknown>(path);
        expect(status).toBe(200);
        expect(JSON.stringify(body)).toContain(api.globex.organizationId);
        expect(leaked(JSON.stringify(body))).toEqual([]);
        expect(JSON.stringify(body)).not.toContain('acme');
      }
    }
    // Its user belongs to acme too, but the token does not.
    expect((await both.get<unknown>('/api/v1/orgs')).body).toMatchObject({ items: [{}, {}] });

    const refused = async (method: string, path: string, body?: object) => {
      const answer = await stranger.call(method, path, body);
      return [answer.status, answer.body.error.code];
    };
    const notFound = [404, 'not_found'];
    expect(await refused('POST', '/api/v1/me/active-org', { organizationSlug: 'acme' })).toEqual(notFound);
    expect((await stranger.get<unknown>('/api/v1/me/tokens')).body).toEqual({ items: [], nextCursor: null });
    expect(await refused('DELETE', `/api/v1/me/tokens/${acme.tokenId}`)).toEqual(notFound);
    const token = { name: 'Probe', scopes: ['session.create'] };
    const { organizationId } = api.acme;
    expect(await refused('POST', '/api/v1/me/tokens', { ...token, organizationId })).toEqual(notFound);
    const elsewhere = { ...token, organizationId: api.globex.organizationId, projectId: acme.projectId };
    expect(await refused('POST', '/api/v1/me/tokens', elsewhere)).toEqual(notFound);

    // An admin of an organization administers no other, and not the platform.
    const change = { changes: [{ key: 'session.idleTimeoutSeconds', value: 60 }] };
    const platform: [string, string, object?][] = [
      ['GET', '/settings'],
      ['POST', '/settings/preview', change],
      ['PUT', '/settings', change],
      ['GET', '/settings/history'],
      ['POST', '/settings/rollback/preview', { entryId: acme.settingsEntryId }],
      ['POST', '/settings/rollback', { entryId: acme.settingsEntryId }],
    ];
    const tested = platform.map(([method, path]) => `${method} /api/v1/platform${path}`);
    expect(tested.sort()).toEqual(
      Object.keys(OUTSIDE)
        .filter((route) => route.includes('/platform/'))
        .sort(),
    );
    for (const [method, path, body] of platform) {
      expect(await refused(method, `/api/v1/platform${path}`, body)).toEqual([403, 'forbidden']);
    }
    expect(await dump(organizationId)).toEqual(before);
  });

  it('keeps SSH keys to the person who added them', async () => {
    const { public: publicKey } = newSshKey();
    const added = await both.post<SshKey>('/api/v1/me/ssh-keys', { publicKey });
    expect(added.status).toBe(201);
    const before = await dump(api.acme.organizationId);
    expect((await stranger.get<unknown>('/api/v1/me/ssh-keys')).body).toEqual({ items: [] });
    expect((await stranger.call('DELETE', `/api/v1/me/ssh-keys/${added.body.id}`)).status).toBe(404);
    expect((await both.get<SshKeyList>('/api/v1/me/ssh-keys')).body.items).toHaveLength(1);
    expect(await dump(api.acme.organizationId)).toEqual(before);
  });

  it("does not lead a member of globex to acme's page, or say that there is one", async () => {
    const grant = api.db.owner.updateTable('access_grants').where('id', '=', acme.grantId);
    const name = '3000-abcdefghijklmnop';
    await grant.set({ kind: 'page', target_port: 3000, page_name: name }).execute();
    const answerFor = async (page: string) => {
      const response = await stranger.fetch('GET', `/api/v1/pages/${page}`);
      return { status: response.status, body: await response.text() };
    };
    const answer = await answerFor(name);
    expect(answer.status).toBe(404);
    expect(answer).toEqual(await answerFor('3000-ponmlkjihgfedcba'));
    await grant.set({ kind: 'terminal', target_port: null, page_name: null }).execute();
  });

  // Upgrades are not routes, so the list above does not know this path.
  it("does not open acme's terminals to a member of globex who has the ticket", async () => {
    const { organizationId } = api.acme;
    const ticketOf = async () => {
      const ticket = newToken();
      const expires = new Date(api.clock.now().getTime() + 30_000);
      await api.db.owner
        .updateTable('access_grants')
        .set({ ticket_hash: hashToken(ticket), ticket_expires_at: expires, ticket_used_at: null })
        .where('id', '=', acme.grantId)
        .execute();
      return ticket;
    };
    const ticket = await ticketOf();
    const before = await dump(organizationId);
    const statusOf = (slug: string, headers: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) => {
        const path = `/api/v1/orgs/${slug}/sessions/${acme.sessionId}/access/${acme.grantId}/stream`;
        const socket = new WebSocket(`${api.url.replace('http', 'ws')}${path}?ticket=${ticket}`, {
          headers: { origin: 'http://127.0.0.1:5173', ...headers },
        });
        socket.on('unexpected-response', (upgrade, response) => {
          resolve(response.statusCode);
          upgrade.destroy();
        });
        socket.on('open', () => {
          reject(new Error('the terminal was opened'));
        });
        socket.on('error', () => undefined);
      });
    expect(await statusOf('acme', stranger.credentials)).toBe(404);
    expect(await statusOf('globex', stranger.credentials)).toBe(403);
    // An admin of both, in another sign-in than the one the ticket was made in.
    expect(await statusOf('globex', both.credentials)).toBe(403);
    expect(await statusOf('acme', { authorization: `Bearer ${globexToken}` })).toBe(401);
    expect(await dump(organizationId)).toEqual(before);
  });

  it("does not let globex's token manage acme's sessions over MCP", async () => {
    const client = new Client({ name: 'gate', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${api.url}/mcp/v1/manage`), {
        requestInit: { headers: { authorization: `Bearer ${globexToken}` } },
      }),
    );
    try {
      const before = await dump(api.acme.organizationId);
      const { sessionId, approvalId, projectId } = acme;
      const calls: Record<string, object> = {
        list_projects: {},
        list_sessions: { owner: 'all' },
        create_session: { projectId, harness: 'fake' },
        send_message: { sessionId, body: 'probe', wait: false },
        get_session: { sessionId },
        get_messages: { sessionId },
        list_pending_approvals: { sessionId },
        answer_approval: { sessionId, approvalId, decision: 'allow' },
        end_session: { sessionId },
      };
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name).sort()).toEqual(Object.keys(calls).sort());
      for (const [name, args] of Object.entries(calls)) {
        const answer = await client.callTool({ name, arguments: { ...args } });
        const text = JSON.stringify(answer.structuredContent);
        if (name.startsWith('list_') && name !== 'list_pending_approvals') {
          expect(answer.isError, name).toBeFalsy();
          expect(leaked(text), name).toEqual([]);
        } else {
          expect(text, name).toContain('"code":"not_found"');
        }
      }
      expect(await dump(api.acme.organizationId)).toEqual(before);
    } finally {
      await client.close();
    }
  });

  it("does not accept globex's signature for a webhook of acme", async () => {
    const make = async (slug: string, projectId: string) => {
      const input = { ...webhook, name: 'Signed', projectId };
      const made = await both.post<CreatedWebhookEndpoint>(`/api/v1/orgs/${slug}/webhooks`, input);
      expect(made.status).toBe(201);
      return made.body;
    };
    const target = await make('acme', api.acme.projectId);
    const own = await make('globex', api.globex.projectId);
    const deliver = (path: string, secret: string) => {
      const body = '{"probe":true}';
      const at = String(Math.floor(api.clock.now().getTime() / 1000));
      const mac = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');
      const headers = { 'content-type': 'application/json', 'yoke-signature': `t=${at},v1=${mac}` };
      return fetch(`${api.url}${path}`, { method: 'POST', headers, body });
    };
    const before = await dump(api.acme.organizationId);
    const refused = await deliver(target.path, own.secret);
    expect(refused.status).toBe(401);
    const nothing = await deliver(`/hooks/v1/${unknown.endpointId}`, own.secret);
    expect(await refused.json()).toEqual(await nothing.json());
    expect(await dump(api.acme.organizationId)).toEqual(before);
    // The request itself was right.
    expect((await deliver(own.path, own.secret)).status).toBe(202);
  });

  it('does not connect a git account in acme for somebody of globex', async () => {
    const now = api.clock.now();
    const state = await withTenant(api.db.app, api.acme, (trx) =>
      createGitConnect(trx, api.acme, {
        host: 'github',
        clientId: 'probe',
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      }),
    );
    const accounts = () => dump(api.acme.organizationId).then((all) => JSON.stringify(all['git_accounts']));
    const before = await accounts();
    const answer = await stranger.fetch('GET', `/oauth/git/callback?code=x&state=${state}`);
    expect(answer.headers.get('location')).toBe('/?connect=failed&reason=wrong_user');
    expect(await accounts()).toBe(before);
  });

  it("does not finish a sign-in to acme's connector for somebody of globex", async () => {
    const now = api.clock.now();
    const state = await withTenant(api.db.app, api.acme, (trx) =>
      createConnectorSignIn(trx, api.acme, {
        connectorId: acme.connectorId,
        shared: true,
        issuer: 'https://as.test',
        clientId: 'c',
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      }),
    );
    const answer = await stranger.fetch('GET', `/oauth/connectors/callback?code=x&state=${state}`);
    expect(answer.status).toBe(302);
    const location = answer.headers.get('location') ?? '';
    expect(new URL(location, api.url).searchParams.get('signIn')).toBe('failed');
    const credentials = await api.db.owner
      .selectFrom('connector_credentials')
      .select('user_id')
      .where('connector_id', '=', acme.connectorId)
      .execute();
    expect(credentials.map(({ user_id }) => user_id)).toEqual([api.acme.userId]);
  });
});
