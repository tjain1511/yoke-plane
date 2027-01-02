import { setTimeout as sleep } from 'node:timers/promises';
import { type RawBuilder, sql } from 'kysely';
import type { Db } from './client.ts';
import {
  addConnectorCredential,
  allowToolForSession,
  enableRepositoryServers,
  appendAudit,
  appendEvent,
  beginIdempotent,
  createApproval,
  createConnector,
  createConnectorHarnessSignInStart,
  putConnectorHarnessSignIn,
  changeSessionUnavailable,
  createAccessGrant,
  createPageTicket,
  addNetworkPeer,
  addSshConnection,
  createAccountPool,
  createApiToken,
  createConnectorRefresh,
  createConnectorSignIn,
  connectGitAccount,
  createGitConnect,
  createHarnessSignIn,
  createRepositoryOperation,
  putGitApp,
  createAwsSignIn,
  createSecretBinding,
  createSecretLease,
  createSecretSource,
  createMachineGeneration,
  createSession,
  createUpload,
  createWorkspaceRequest,
  databaseArtifactStore,
  databaseAttachmentStore,
  saveArtifact,
  setWorkspaceOverview,
  createPlugin,
  createSkill,
  databasePluginStore,
  databaseSkillStore,
  giveTurnPlugins,
  giveTurnSkills,
  setSessionPlugins,
  setSessionSkills,
  type Machine,
  type NewSession,
  createEventSubscription,
  createHarnessAccount,
  createInvitation,
  createWebhookEndpoint,
  createWebSession,
  insertSecret,
  insertSessionRepository,
  lockWebhookConversation,
  markSessionSeen,
  mintGatewayToken,
  mintRuntimeToken,
  pinSession,
  saveActivity,
  createActivityMessage,
  putConnectorOAuth,
  putConnectorToolRule,
  recordLimitHit,
  recordTurnUsage,
  recordWebhookDelivery,
  setMachineNetwork,
  setMachineStatus,
  setPoolAccounts,
  setSessionConnectors,
  setSessionSecretBindings,
  takeRateLimit,
  writeSettings,
} from './repositories/index.ts';
import { seed } from './seed.ts';
import { type TenantContext, withTenant } from './tenancy.ts';
import { newId } from './values.ts';

/** A seeded organization, acting as its most privileged seeded user. For integration tests. */
export interface TestTenant extends TenantContext {
  projectId: string;
  profileId: string;
  profileVersionId: string;
}

/** Seeds the database and returns its two organizations. */
export async function loadTenants(owner: Db): Promise<{ acme: TestTenant; globex: TestTenant }> {
  await seed(owner);
  const load = (slug: string): Promise<TestTenant> =>
    owner
      .selectFrom('organizations as o')
      .innerJoin('memberships as m', 'm.organization_id', 'o.id')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.organization_id', 'o.id')
      .innerJoin('provider_profiles as pp', 'pp.organization_id', 'o.id')
      .innerJoin('provider_profile_versions as v', 'v.profile_id', 'pp.id')
      .select([
        'o.id as organizationId',
        'm.user_id as userId',
        'm.role',
        'p.id as projectId',
        'pp.id as profileId',
        'v.id as profileVersionId',
      ])
      .where('o.slug', '=', slug)
      .where('u.email', '=', 'admin@example.test')
      .executeTakeFirstOrThrow();
  return { acme: await load('acme'), globex: await load('globex') };
}

/** Input for `createSession`: 15 minutes idle, 7 days lifetime. */
export const sessionInput = (tenant: TestTenant, now: Date): NewSession => ({
  projectId: tenant.projectId,
  providerProfileId: tenant.profileId,
  providerProfileVersionId: tenant.profileVersionId,
  harness: 'fake',
  title: 'Test session',
  effective: {
    idleTimeoutSeconds: 900,
    maxLifetimeSeconds: 604_800,
    sources: { 'vm.idle_timeout': 'platform' },
  },
  now,
});

/** A session with one message, its queued turn and a requested machine. */
export async function createTestSession(
  db: Db,
  tenant: TestTenant,
  now: Date,
): Promise<{ sessionId: string; turnId: string; machine: Machine }> {
  return withTenant(db, tenant, async (trx) => {
    const { session, first } = await createSession(trx, tenant, {
      ...sessionInput(tenant, now),
      firstMessage: 'hello',
    });
    const machine = await createMachineGeneration(trx, tenant, {
      sessionId: session.id,
      profileVersionId: tenant.profileVersionId,
      now,
    });
    if (!first || !machine.ok) throw new Error('fixture failed');
    return { sessionId: session.id, turnId: first.turnId, machine: machine.value };
  });
}

/**
 * Puts at least one row of this tenant in every tenant table and returns its session. Extend it with
 * each new table: the tests of tenant isolation are only as good as this.
 */
export async function populateTenant(db: Db, tenant: TestTenant, now: Date): Promise<string> {
  const { sessionId, turnId, machine } = await createTestSession(db, tenant, now);
  const webSession = await createWebSession(db, {
    userId: tenant.userId,
    activeOrganizationId: tenant.organizationId,
    expiresAt: new Date(now.getTime() + 60_000),
  });
  await withTenant(db, tenant, async (trx) => {
    const expiresAt = new Date(now.getTime() + 60_000);
    await createApproval(trx, tenant, {
      sessionId,
      turnId,
      callId: 'c1',
      source: 'harness',
      connector: 'shell',
      tool: 'run',
      arguments: {},
      expiresAt,
    });
    await saveActivity(trx, tenant, {
      sessionId,
      now,
      activity: {
        ...{ id: 'a1', turnId, kind: 'subagent', title: 'Look', detail: null, callId: null, parentId: null },
        ...{ stoppable: true, reports: 'progress', status: 'running', ending: null, exitCode: null },
        ...{ result: null, stopping: false, startedAt: now.toISOString(), endedAt: null },
      },
    });
    await createActivityMessage(trx, tenant, { sessionId, turnId, activityId: 'a1', body: 'Go on', now });
    await createUpload(trx, tenant, databaseAttachmentStore, {
      ...{ name: 'a.png', mediaType: 'image/png', width: 1, height: 1, now },
      content: Buffer.from('not read again'),
    });
    const skill = await createSkill(trx, tenant, databaseSkillStore, {
      ...{ ownerUserId: null, projectId: null, name: 'synthetic', onByDefault: false, now },
      content: { description: 'Synthetic', whenToUse: '', instructions: 'Do nothing.', files: [] },
      origin: { kind: 'written' },
    });
    if (!skill.ok) throw new Error(skill.error);
    await setSessionSkills(trx, tenant, { sessionId, skills: [skill.value], now });
    await giveTurnSkills(trx, tenant, { sessionId, turnId, skills: [skill.value] });
    const plugin = await createPlugin(trx, tenant, databasePluginStore, {
      ...{ ownerUserId: null, projectId: null, name: 'synthetic', onByDefault: false, now },
      package: {
        ...{ name: 'synthetic', skills: [], agents: [], hooks: [], servers: [] },
        commands: [{ name: 'go', description: '', argumentHint: '', instructions: 'Go.' }],
        files: [{ path: 'commands/go.md', executable: false, content: 'R28u' }],
      },
      contents: {
        ...{ description: 'Synthetic', version: null, skills: [], agents: [], hooks: [], servers: [] },
        ...{ remoteServers: [], scripts: [], notes: [], runs: null },
        commands: [{ name: 'go', description: '', argumentHint: '' }],
      },
      origin: { kind: 'upload' },
    });
    if (!plugin.ok) throw new Error(plugin.error);
    await setSessionPlugins(trx, tenant, {
      ...{ sessionId, plugins: [plugin.value], withoutConnectors: false, now },
    });
    await giveTurnPlugins(trx, tenant, { sessionId, turnId, plugins: [plugin.value] });
    await mintRuntimeToken(trx, tenant, { machineId: machine.id, expiresAt });
    await pinSession(trx, tenant, { sessionId, now });
    await markSessionSeen(trx, tenant, { sessionId, now });
    await beginIdempotent(trx, tenant, { actor: 'a', key: 'k', requestHash: 'h', now });
    await appendAudit(trx, tenant, {
      at: now,
      actorUserId: tenant.userId,
      actorKind: 'user',
      action: 'session.create',
      targetType: 'session',
      targetId: sessionId,
      outcome: 'ok',
      detail: {},
    });
    const secretId = newId();
    await insertSecret(trx, tenant, {
      id: secretId,
      ownerUserId: null,
      kind: 'synthetic',
      name: 'synthetic',
      version: 1,
      fingerprint: '00000000',
      sealed: {
        keyId: 'k',
        wrappedKey: Buffer.from('w'),
        nonce: Buffer.from('n'),
        ciphertext: Buffer.from('x'),
      },
      now,
    });
    const account = await createHarnessAccount(trx, tenant, {
      ownerUserId: null,
      harness: 'fake',
      mode: 'api_key',
      label: 'synthetic',
      secretId,
      now,
    });
    if (!account.ok) throw new Error(account.error);
    const used = { turnId, accountId: account.value.id, now };
    const limit = { window: null, minutes: null, resetsAt: null };
    await recordLimitHit(trx, tenant, { ...used, limit });
    const tokens = { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 };
    const model = { model: 'synthetic', reasoningTokens: 0, reportedCostMicros: 1 };
    const cost = { micros: 1, source: 'reported' } as const;
    await recordTurnUsage(trx, tenant, { ...used, parts: [{ ...tokens, ...model, cost }] });
    const pool = await createAccountPool(trx, tenant, {
      name: 'synthetic',
      harness: 'fake',
      maxSessionsPerAccount: 1,
      now,
    });
    if (!pool.ok) throw new Error(pool.error);
    await setPoolAccounts(trx, tenant, { pool: pool.value, accountIds: [account.value.id] });
    await createApiToken(trx, tenant, {
      serviceRole: 'member',
      name: 'synthetic',
      scopes: ['session.create'],
      expiresAt,
      now,
    });
    await takeRateLimit(trx, tenant, { bucket: 'synthetic', perMinute: 1, now });
    const endpoint = await createWebhookEndpoint(trx, tenant, {
      name: 'synthetic',
      projectId: tenant.projectId,
      harness: 'fake',
      harnessAccountId: null,
      harnessAccountPoolId: pool.value.id,
      providerProfileId: null,
      connectorIds: [],
      repository: null,
      promptTemplate: 'x',
      mode: 'new_session',
      conversationKeyPath: null,
      signatureScheme: 'yoke_v1',
      deliveryIdHeader: 'Yoke-Delivery-Id',
      storePayloadExcerpt: false,
      rateLimitPerMinute: 1,
      enabled: true,
      secretId,
      now,
    });
    await recordWebhookDelivery(trx, tenant, {
      endpointId: endpoint.id,
      externalId: 'd1',
      signedSha256: 's',
      payloadSha256: 'p',
      payloadExcerpt: null,
      now,
    });
    await lockWebhookConversation(trx, tenant, { endpointId: endpoint.id, key: 'k' });
    await createEventSubscription(trx, tenant, {
      name: 'synthetic',
      url: 'https://receiver.test/',
      eventTypes: ['turn.interrupted'],
      projectId: null,
      includeContent: true,
      enabled: true,
      secretId,
      now,
    });
    // Reaches the subscription, so it also makes a delivery.
    await appendEvent(trx, tenant, { sessionId, event: { v: 1, type: 'turn.interrupted', turnId } });
    const connector = await createConnector(trx, tenant, {
      ownerUserId: null,
      name: 'synthetic',
      displayName: 'Synthetic',
      transport: 'http',
      url: 'http://mcp.test',
      command: null,
      args: [],
      environment: {},
      auth: 'none',
      headerName: null,
      credentialVariable: null,
      credentialMode: 'per_user',
      policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
      now,
    });
    if (!connector.ok) throw new Error(connector.error);
    const { id: connectorId } = connector.value;
    await addConnectorCredential(trx, tenant, { connectorId, holder: tenant.userId, secretId, now });
    const rule = { connectorId, userId: null, tool: 't', effect: 'deny', locked: true, now } as const;
    await putConnectorToolRule(trx, tenant, rule);
    await setSessionConnectors(trx, tenant, { sessionId, connectors: [connector.value], now });
    await allowToolForSession(trx, tenant, { sessionId, connectorId, tool: 't', now });
    await putConnectorHarnessSignIn(trx, tenant, {
      ...{ connectorId, userId: tenant.userId, harness: 'fake', secretId, expiresAt: null, now },
    });
    await createConnectorHarnessSignInStart(trx, tenant, {
      ...{ id: newId(), connectorId, harness: 'fake', expiresAt },
    });
    await enableRepositoryServers(trx, tenant, {
      ...{ sessionId, now },
      servers: [{ digest: '0'.repeat(64), name: 'synthetic' }],
    });
    await createConnectorRefresh(trx, tenant, { connectorId, expiresAt });
    await putConnectorOAuth(trx, tenant, {
      connectorId,
      value: { scopes: [], server: null, resource: null, client: null },
      now,
    });
    const signIn = { connectorId, shared: false, issuer: 'https://as.test', clientId: 'c', expiresAt, now };
    await createConnectorSignIn(trx, tenant, signIn);
    await putGitApp(trx, tenant, {
      host: 'github',
      slug: 'synthetic',
      clientId: 'c',
      clientSecretId: secretId,
      updatedAt: now,
    });
    await createHarnessSignIn(trx, tenant, {
      id: newId(),
      harness: 'antigravity',
      target: { label: 'synthetic' },
      expiresAt,
    });
    await createGitConnect(trx, tenant, { host: 'github', clientId: 'c', expiresAt, now });
    const { account: gitAccount } = await connectGitAccount(trx, tenant, {
      host: 'github',
      hostUserId: '1',
      login: 'synthetic',
      displayName: null,
      auth: 'token',
      secretId,
      expiresAt: null,
      now,
    });
    const repositoryId = await insertSessionRepository(trx, tenant, {
      session: { id: sessionId, title: 'synthetic' },
      repository: {
        host: 'github',
        fullName: 'synthetic/repository',
        url: 'https://github.com/synthetic/repository',
        accountId: gitAccount.id,
        requestedRef: null,
      },
      now,
    });
    await createRepositoryOperation(trx, tenant, {
      sessionId,
      repositoryId,
      machineId: machine.id,
      via: null,
      action: { kind: 'refresh' },
      author: null,
      expiresAt,
      now,
    });
    await createWorkspaceRequest(trx, tenant, {
      ...{ sessionId, machineId: machine.id, expiresAt, now },
      task: { kind: 'overview' },
    });
    const overview = { directory: '/workspace', repositories: [] };
    await setWorkspaceOverview(trx, tenant, sessionId, { overview, now });
    await saveArtifact(trx, tenant, databaseArtifactStore, {
      ...{ sessionId, path: 'outputs/report.md', title: 'Report', now },
      ...{ fileKind: 'markdown', mediaType: 'text/markdown', sha256: 'a'.repeat(64) },
      content: Buffer.from('# Report'),
    });
    const source = await createSecretSource(trx, tenant, {
      projectId: null,
      name: 'synthetic',
      config: { kind: 'static' },
      credentialSecretId: secretId,
      now,
    });
    if (!source.ok) throw new Error(source.error);
    const bindingId = await createSecretBinding(trx, tenant, {
      sourceId: source.value,
      projectId: null,
      mode: 'optional',
      delivery: { type: 'environment', variables: { SYNTHETIC: 'value' } },
      now,
    });
    await createAwsSignIn(trx, tenant, {
      sourceId: source.value,
      secretId,
      userCode: 'SYNT-HETI',
      verificationUri: 'https://device.example.test',
      expiresAt,
      pollSeconds: 5,
      now,
    });
    await createSecretLease(trx, tenant, {
      sourceId: source.value,
      sessionId,
      holder: { turnId },
      secretId,
      expiresAt: null,
      now,
    });
    await setSessionSecretBindings(trx, tenant, {
      sessionId,
      leftOutBindingIds: [],
      bindingIds: [bindingId],
      now,
    });
    await changeSessionUnavailable(trx, tenant, {
      sessionId,
      missing: [
        { kind: 'connection', id: source.value, name: 'synthetic', code: 'unavailable', reason: 'synthetic' },
      ],
      over: [],
      now,
    });
    const network = { sourceId: source.value, address: '10.70.0.10', now };
    await addNetworkPeer(trx, tenant, { ...network, publicKey: 'synthetic', privateSecretId: secretId });
    const joined = { ...network, machineId: machine.id, routes: ['10.20.0.0/16'] };
    await setMachineNetwork(trx, tenant, { ...joined, state: 'connected' });
    const { organizationId } = tenant;
    const binding = { organizationId, sessionId, turnId, generation: 1, machineId: machine.id };
    await mintGatewayToken(trx, binding, { expiresAt });
    const { grant } = await createAccessGrant(trx, tenant, {
      sessionId,
      machine,
      webSessionId: webSession.id,
      kind: 'terminal',
      port: null,
      expiresAt,
      ticketExpiresAt: expiresAt,
      now,
    });
    await addSshConnection(trx, tenant, { grantId: grant.id, now });
    await createPageTicket(trx, tenant, {
      grantId: grant.id,
      visitor: { userId: tenant.userId, webSessionId: webSession.id },
      expiresAt,
      now,
    });
    const claimed = { machineId: machine.id, from: 'requested', to: 'provisioning', now } as const;
    if (!(await setMachineStatus(trx, tenant, claimed)).ok) throw new Error('fixture failed');
    await writeSettings(trx, tenant, {
      scope: 'organization',
      scopeId: organizationId,
      changes: [{ key: 'session.idleTimeoutSeconds', before: null, after: { value: 900, locked: false } }],
      now,
    });
    await createInvitation(trx, tenant, {
      email: 'new@example.test',
      role: 'member',
      now,
      expiresAt: new Date(now.getTime() + 60_000),
    });
  });
  return sessionId;
}

const dumpTables = async (
  owner: Db,
  names: readonly { name: string }[],
  where: RawBuilder<unknown> = sql``,
): Promise<Record<string, string[]>> => {
  const result: Record<string, string[]> = {};
  for (const { name } of names) {
    const { rows } = await sql<{ row: string }>`
      select to_jsonb(t)::text as row from ${sql.table(name)} t ${where} order by 1`.execute(owner);
    result[name] = rows.map(({ row }) => row);
  }
  return result;
};

/** Every row of an organization, in every table that has one. To show that something changed nothing. */
export async function dumpOrganization(owner: Db, organizationId: string): Promise<Record<string, string[]>> {
  const { rows } = await sql<{ name: string }>`
    select c.relname as name from pg_class c join pg_attribute a on a.attrelid = c.oid
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
      and a.attname = 'organization_id' order by 1`.execute(owner);
  return dumpTables(owner, rows, sql`where organization_id = ${organizationId}`);
}

/** Every row of every table. Binary columns are in hexadecimal. */
export async function dumpDatabase(owner: Db): Promise<Record<string, string[]>> {
  const { rows } = await sql<{ name: string }>`
    select relname as name from pg_class
    where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not relispartition
    order by 1`.execute(owner);
  return dumpTables(owner, rows);
}

/**
 * Removes every session, job and audit entry, so that tests sharing a database do not see each other's.
 *
 * An api or a worker may still finish what the test before asked for. `truncate` locks one table after the
 * other, as their transactions do in another order, and that is a deadlock. So this takes all the locks or
 * none: while somebody uses one of the tables it holds nothing, and tries again when they had time to go on.
 */
export async function resetSessions(owner: Db): Promise<void> {
  const { rows } = await sql<{ name: string }>`
    with recursive emptied (id) as (
      select unnest(array['sessions', 'jobs', 'audit_log']::regclass[])::oid
      union
      select conrelid from pg_constraint join emptied on confrelid = emptied.id where contype = 'f'
    )
    select id::regclass::text as name from emptied`.execute(owner);
  const tables = sql.join(rows.map(({ name }) => sql.table(name)));
  const deadline = performance.now() + 10_000;
  for (;;) {
    try {
      await owner.transaction().execute(async (trx) => {
        await sql`lock table ${tables} in access exclusive mode nowait`.execute(trx);
        await sql`truncate sessions, jobs, audit_log cascade`.execute(trx);
      });
      return;
    } catch (error) {
      const isInUse = (error as { code?: string }).code === '55P03';
      if (!isInUse || performance.now() > deadline) throw error;
    }
    await sleep(5);
  }
}
