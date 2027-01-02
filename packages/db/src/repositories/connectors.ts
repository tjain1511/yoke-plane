import type {
  ConnectorAuth,
  ConnectorCredentialMode,
  ConnectorPlugin,
  ConnectorPolicy,
  ConnectorToolChanges,
  ConnectorTransport,
  HarnessKind,
  ToolEffect,
} from '@yoke/contracts';
import { err, ok, type Result, toolChanges } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Database, StoredTool } from '../schema.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';
import { removeConnectorHarnessSignIns } from './connector-harness.ts';
import type { CredentialInfo } from './provider-profiles.ts';

/** An MCP server that sessions reach through the gateway, or with the program of their harness. */
export interface Connector {
  id: string;
  /** Null when everybody in the organization may use it. */
  ownerUserId: string | null;
  name: string;
  displayName: string;
  transport: ConnectorTransport;
  url: string | null;
  command: string | null;
  args: string[];
  environment: Record<string, string>;
  auth: ConnectorAuth;
  headerName: string | null;
  credentialVariable: string | null;
  credentialMode: ConnectorCredentialMode;
  /** Whose own program connects to it (ADR 0053). Null: the gateway does, for every harness. */
  harnesses: HarnessKind[] | null;
  policy: ConnectorPolicy;
  /** The last tool list. Null until the server answered once. */
  tools: StoredTool[] | null;
  toolsHash: string | null;
  toolsRefreshedAt: Date | null;
  toolsChangedAt: Date | null;
  toolsChanges: ConnectorToolChanges | null;
  refreshProblem: string | null;
  createdAt: Date;
  disabledAt: Date | null;
  /** Set when it was made for a server of a plugin: sessions have it with a plugin that needs it only. */
  plugin: ConnectorPlugin | null;
}

export const toConnector = (row: Selectable<Database['connectors']>): Connector => ({
  id: row.id,
  ownerUserId: row.owner_user_id,
  name: row.name,
  displayName: row.display_name,
  transport: row.transport,
  url: row.url,
  command: row.command,
  args: row.args,
  environment: row.environment,
  auth: row.auth,
  headerName: row.header_name,
  credentialVariable: row.credential_variable,
  credentialMode: row.credential_mode,
  harnesses: row.harnesses,
  policy: {
    defaultEffect: row.default_effect,
    allowReadOnly: row.allow_read_only,
    locked: row.policy_locked,
  },
  tools: row.tools,
  toolsHash: row.tools_hash,
  toolsRefreshedAt: row.tools_refreshed_at,
  toolsChangedAt: row.tools_changed_at,
  toolsChanges: row.tools_changes,
  refreshProblem: row.refresh_problem,
  createdAt: row.created_at,
  disabledAt: row.disabled_at,
  plugin:
    row.plugin_id === null || row.plugin_name === null || row.plugin_server === null
      ? null
      : { id: row.plugin_id, name: row.plugin_name, server: row.plugin_server },
});

/**
 * PostgreSQL NOTIFY channel that says "the tools of some session may have changed": a grant, a rule,
 * a tool list or a connector's status. Payload: the organization's ID.
 */
export const CONNECTOR_CHANGES_CHANNEL = 'connector_changes';

/** Sent on commit. */
export async function notifyConnectorChange(trx: Trx, { organizationId }: TenantScope): Promise<void> {
  await sql`select pg_notify(${CONNECTOR_CHANGES_CHANNEL}, ${organizationId})`.execute(trx);
}

export type NewConnector = Pick<
  Connector,
  | 'ownerUserId'
  | 'name'
  | 'displayName'
  | 'transport'
  | 'url'
  | 'command'
  | 'args'
  | 'environment'
  | 'auth'
  | 'headerName'
  | 'credentialVariable'
  | 'credentialMode'
  | 'policy'
> & {
  harnesses?: HarnessKind[] | undefined;
  /** Lock the plugin, and check that the server has no connector yet. */
  plugin?: ConnectorPlugin | undefined;
  now: Date;
};

/** Refuses a name that the same owner already uses. */
export async function createConnector(
  trx: Trx,
  ctx: TenantContext,
  input: NewConnector,
): Promise<Result<Connector, 'name_taken'>> {
  const row = await trx
    .insertInto('connectors')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      owner_user_id: input.ownerUserId,
      name: input.name,
      display_name: storableText(input.displayName),
      transport: input.transport,
      url: input.url,
      command: input.command,
      args: toJson(input.args),
      environment: toJson(input.environment),
      auth: input.auth,
      header_name: input.headerName,
      credential_variable: input.credentialVariable,
      credential_mode: input.credentialMode,
      harnesses: input.harnesses ? toJson(input.harnesses) : null,
      default_effect: input.policy.defaultEffect,
      allow_read_only: input.policy.allowReadOnly,
      policy_locked: input.policy.locked,
      created_by: ctx.userId,
      created_at: input.now,
      plugin_id: input.plugin?.id ?? null,
      plugin_name: input.plugin?.name ?? null,
      plugin_server: input.plugin?.server ?? null,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returningAll()
    .executeTakeFirst();
  if (!row) return err('name_taken');
  // Sessions that have the plugin have it from now on.
  if (input.plugin) await notifyConnectorChange(trx, ctx);
  return ok(toConnector(row));
}

/** Those a user may use: the organization's, then their own, by name. */
export async function listConnectors(trx: Trx, ctx: TenantContext): Promise<Connector[]> {
  const rows = await trx
    .selectFrom('connectors')
    .selectAll()
    .where('organization_id', '=', ctx.organizationId)
    .where('removed_at', 'is', null)
    .where((eb) => eb.or([eb('owner_user_id', 'is', null), eb('owner_user_id', '=', ctx.userId)]))
    .orderBy('owner_user_id', (order) => order.asc().nullsFirst())
    .orderBy('name')
    .execute();
  return rows.map(toConnector);
}

/** Those for the servers of a plugin. */
export async function listPluginConnectors(
  trx: Trx,
  tenant: TenantScope,
  pluginId: string,
): Promise<Connector[]> {
  const rows = await trx
    .selectFrom('connectors')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('plugin_id', '=', pluginId)
    .where('removed_at', 'is', null)
    .orderBy('name')
    .execute();
  return rows.map(toConnector);
}

/**
 * Makes the connector of one plugin that of another, which needs the same address. Lock both plugins, and
 * check that the people who use the other one could have it.
 */
export async function handOverConnector(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, to }: { connectorId: string; to: ConnectorPlugin },
): Promise<void> {
  await trx
    .updateTable('connectors')
    .set({ plugin_id: to.id, plugin_name: to.name, plugin_server: to.server })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', connectorId)
    .where('removed_at', 'is', null)
    .execute();
  await notifyConnectorChange(trx, tenant);
}

/** Any connector of the organization that was not removed. Check the owner before using it. */
export async function getConnector(
  trx: Trx,
  tenant: TenantScope,
  connectorId: string,
): Promise<Connector | undefined> {
  const row = await trx
    .selectFrom('connectors')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', connectorId)
    .where('removed_at', 'is', null)
    .executeTakeFirst();
  return row && toConnector(row);
}

export async function updateConnector(
  trx: Trx,
  tenant: TenantScope,
  connectorId: string,
  patch: {
    displayName?: string | undefined;
    credentialMode?: ConnectorCredentialMode | undefined;
    policy?: ConnectorPolicy | undefined;
    /** Null enables it. */
    disabledAt?: Date | null | undefined;
  },
): Promise<void> {
  const change = {
    ...(patch.displayName !== undefined && { display_name: storableText(patch.displayName) }),
    ...(patch.credentialMode !== undefined && { credential_mode: patch.credentialMode }),
    ...(patch.policy && {
      default_effect: patch.policy.defaultEffect,
      allow_read_only: patch.policy.allowReadOnly,
      policy_locked: patch.policy.locked,
    }),
    ...(patch.disabledAt !== undefined && { disabled_at: patch.disabledAt }),
  };
  if (Object.keys(change).length === 0) return;
  if (patch.policy) await deleteToolGrants(trx, tenant, { connectorId });
  await trx
    .updateTable('connectors')
    .set(change)
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', connectorId)
    .execute();
  await notifyConnectorChange(trx, tenant);
}

/**
 * Takes the connector away from every session and ends its credentials. Returns the secrets to
 * revoke in the same transaction.
 */
export async function removeConnector(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, now }: { connectorId: string; now: Date },
): Promise<string[]> {
  // First, so that a credential added at the same time waits for this row and then finds it removed.
  await trx
    .updateTable('connectors')
    .set({ removed_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', connectorId)
    .where('removed_at', 'is', null)
    .execute();
  await trx
    .deleteFrom('session_connectors')
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .execute();
  const credentials = await trx
    .updateTable('connector_credentials')
    .set({ revoked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .where('revoked_at', 'is', null)
    .returning('secret_id')
    .execute();
  const clients = await trx
    .deleteFrom('connector_oauth')
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .returning('client_secret_id')
    .execute();
  const signIns = await removeConnectorHarnessSignIns(trx, tenant, { connectorId });
  await notifyConnectorChange(trx, tenant);
  return [
    ...signIns,
    ...credentials.map(({ secret_id }) => secret_id),
    ...clients.flatMap(({ client_secret_id }) => client_secret_id ?? []),
  ];
}

/** Holds off a removal and other changes of the same connector until the transaction ends. */
export async function lockConnector(
  trx: Trx,
  tenant: TenantScope,
  connectorId: string,
): Promise<Connector | undefined> {
  const row = await trx
    .selectFrom('connectors')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', connectorId)
    .where('removed_at', 'is', null)
    .forNoKeyUpdate()
    .executeTakeFirst();
  return row && toConnector(row);
}

// ---------------------------------------------------------------- Tool lists

/** Stores what the server answered and what that changed. */
export async function recordConnectorTools(
  trx: Trx,
  tenant: TenantScope,
  input: { connectorId: string; tools: StoredTool[]; hash: string; now: Date },
): Promise<void> {
  const before = await lockConnector(trx, tenant, input.connectorId);
  if (!before) return;
  const hashes = (tools: StoredTool[]) => new Map(tools.map(({ name, hash }) => [name, hash]));
  const changed = before.toolsHash !== input.hash;
  await trx
    .updateTable('connectors')
    .set({
      tools: toJson(input.tools),
      tools_hash: input.hash,
      tools_refreshed_at: input.now,
      tools_changes: before.tools && toJson(toolChanges(hashes(before.tools), hashes(input.tools))),
      refresh_problem: null,
      ...(changed && { tools_changed_at: input.now }),
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', input.connectorId)
    .execute();
  if (changed) await notifyConnectorChange(trx, tenant);
}

/** Keeps the last list, so that a server that is down for a moment does not lose its tools. */
export async function recordConnectorProblem(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, problem }: { connectorId: string; problem: string },
): Promise<void> {
  await trx
    .updateTable('connectors')
    .set({ refresh_problem: storableText(problem) })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', connectorId)
    .execute();
}

// ---------------------------------------------------------------- Credentials

/** Whose credential calls of `userId` use: null means the organization's. */
export const credentialHolder = (
  connector: Pick<Connector, 'credentialMode'>,
  userId: string,
): string | null => (connector.credentialMode === 'shared' ? null : userId);

export interface ConnectorCredential {
  id: string;
  secretId: string;
  /** The server ended this sign-in, and it could not be renewed. */
  signInRequired: boolean;
  credential: CredentialInfo;
}

/** The active credential of exactly this holder. Never falls back to another one. */
export async function getConnectorCredential(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, holder }: { connectorId: string; holder: string | null },
): Promise<ConnectorCredential | undefined> {
  const row = await trx
    .selectFrom('connector_credentials as c')
    .innerJoin('secrets as s', 's.id', 'c.secret_id')
    .select([
      'c.id',
      'c.secret_id as secretId',
      'c.sign_in_required_at as signInRequiredAt',
      's.version',
      's.fingerprint',
      's.created_at as createdAt',
      's.rotated_at as rotatedAt',
      's.last_used_at as lastUsedAt',
    ])
    .where('c.organization_id', '=', tenant.organizationId)
    .where('c.connector_id', '=', connectorId)
    .where('c.user_id', holder === null ? 'is' : '=', holder)
    .where('c.revoked_at', 'is', null)
    .executeTakeFirst();
  if (!row) return undefined;
  const { id, secretId, signInRequiredAt, ...credential } = row;
  return { id, secretId, signInRequired: signInRequiredAt !== null, credential };
}

/** For a holder without an active credential. Hold the connector's lock. */
export async function addConnectorCredential(
  trx: Trx,
  ctx: TenantContext,
  input: { connectorId: string; holder: string | null; secretId: string; now: Date },
): Promise<void> {
  await trx
    .insertInto('connector_credentials')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      connector_id: input.connectorId,
      user_id: input.holder,
      secret_id: input.secretId,
      created_by: ctx.userId,
      created_at: input.now,
    })
    .execute();
}

/** Revoke its secret in the same transaction. */
export async function revokeConnectorCredential(
  trx: Trx,
  tenant: TenantScope,
  { credentialId, now }: { credentialId: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('connector_credentials')
    .set({ revoked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', credentialId)
    .where('revoked_at', 'is', null)
    .execute();
}

// ---------------------------------------------------------------- Rules for single tools

export interface ConnectorToolRules {
  /** By the server's name for the tool. */
  connector: ReadonlyMap<string, { effect: ToolEffect; locked: boolean }>;
  user: ReadonlyMap<string, ToolEffect>;
}

/** The connector's rules and those of one user. */
export async function getConnectorToolRules(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, userId }: { connectorId: string; userId: string },
): Promise<ConnectorToolRules> {
  const rows = await trx
    .selectFrom('connector_tool_rules')
    .select(['tool', 'effect', 'locked', 'user_id'])
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .where((eb) => eb.or([eb('user_id', 'is', null), eb('user_id', '=', userId)]))
    .execute();
  return {
    connector: new Map(
      rows.flatMap(({ user_id, tool, effect, locked }) => (user_id ? [] : [[tool, { effect, locked }]])),
    ),
    user: new Map(rows.flatMap(({ user_id, tool, effect }) => (user_id ? [[tool, effect]] : []))),
  };
}

/**
 * `userId` null sets the connector's own rule. `effect` null removes the rule. Whom the rule is for is asked
 * again about tools that they allowed for a session.
 */
export async function putConnectorToolRule(
  trx: Trx,
  ctx: TenantContext,
  rule: {
    connectorId: string;
    userId: string | null;
    tool: string;
    effect: ToolEffect | null;
    locked: boolean;
    now: Date;
  },
): Promise<void> {
  await deleteToolGrants(trx, ctx, rule);
  if (rule.effect === null) {
    await trx
      .deleteFrom('connector_tool_rules')
      .where('organization_id', '=', ctx.organizationId)
      .where('connector_id', '=', rule.connectorId)
      .where('user_id', rule.userId === null ? 'is' : '=', rule.userId)
      .where('tool', '=', rule.tool)
      .execute();
  } else {
    const change = {
      effect: rule.effect,
      locked: rule.locked,
      updated_by: ctx.userId,
      updated_at: rule.now,
    };
    await trx
      .insertInto('connector_tool_rules')
      .values({
        id: newId(),
        organization_id: ctx.organizationId,
        connector_id: rule.connectorId,
        user_id: rule.userId,
        tool: rule.tool,
        ...change,
      })
      .onConflict((conflict) =>
        conflict.columns(['organization_id', 'connector_id', 'user_id', 'tool']).doUpdateSet(change),
      )
      .execute();
  }
  await notifyConnectorChange(trx, ctx);
}

// ---------------------------------------------------------------- Tools allowed for one session

export interface SessionTool {
  sessionId: string;
  connectorId: string;
  /** The server's name for it. */
  tool: string;
}

/** The acting user allows a tool for the rest of a session. */
export async function allowToolForSession(
  trx: Trx,
  ctx: TenantContext,
  { sessionId, connectorId, tool, now }: SessionTool & { now: Date },
): Promise<void> {
  await trx
    .insertInto('session_tool_grants')
    .values({
      organization_id: ctx.organizationId,
      session_id: sessionId,
      connector_id: connectorId,
      tool,
      granted_by: ctx.userId,
      granted_at: now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

export async function isToolAllowedForSession(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, connectorId, tool }: SessionTool,
): Promise<boolean> {
  const row = await trx
    .selectFrom('session_tool_grants')
    .select('tool')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('connector_id', '=', connectorId)
    .where('tool', '=', tool)
    .executeTakeFirst();
  return row !== undefined;
}

/** The tools of a connector that somebody allowed for the rest of a session. */
export async function listToolsAllowedForSession(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, connectorId }: Omit<SessionTool, 'tool'>,
): Promise<Set<string>> {
  const rows = await trx
    .selectFrom('session_tool_grants')
    .select('tool')
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('connector_id', '=', connectorId)
    .execute();
  return new Set(rows.map(({ tool }) => tool));
}

/** Without `tool` for every tool of the connector, and without `userId` for everybody. */
async function deleteToolGrants(
  trx: Trx,
  tenant: TenantScope,
  { connectorId, tool, userId = null }: { connectorId: string; tool?: string; userId?: string | null },
): Promise<void> {
  await trx
    .deleteFrom('session_tool_grants')
    .where('organization_id', '=', tenant.organizationId)
    .where('connector_id', '=', connectorId)
    .$if(tool !== undefined, (qb) => qb.where('tool', '=', tool ?? ''))
    .$if(userId !== null, (qb) => qb.where('granted_by', '=', userId ?? ''))
    .execute();
}
