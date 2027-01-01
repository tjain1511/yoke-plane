import type {
  ConnectorHarnessView,
  ConnectorsReported,
  HarnessKind,
  PermissionMode,
  ResourceRef,
  Session,
  StoredSessionEvent,
  ToolRule,
  TurnConnector,
  UnavailableResource,
} from '@yoke/contracts';
import {
  appendAudit,
  type Connector,
  getConnectorHarnessSignIn,
  getConnectorToolRules,
  getToolRequest,
  listSessionConnectors,
  listSessionUnavailable,
  listToolsAllowedForSession,
  type StoredTool,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import { type Availability, connectorToolRules, decideTool, type ResolvedSettings } from '@yoke/domain';
import { getHarnessAdapter, isToolDenial, registeredHarnessKinds } from '@yoke/harness-adapters';
import { changesOf } from './availability.ts';
import type { ApiConfig } from './config.ts';
import { type AccessDeps, freshAccess, type HarnessAccess } from './harness-access.ts';
import { offersHarness, type SettingsConfig } from './settings.ts';

/** Connectors that the program of a harness in the session connects to, instead of the gateway (ADR 0053). */
interface Connecting {
  harnesses: HarnessKind[];
  url: string;
}
export type HarnessConnector = Connector & Connecting;
export const isForHarness = <One extends Connector>(connector: One): connector is One & Connecting =>
  connector.harnesses !== null && connector.url !== null;

/** The harnesses for which somebody may add one here. Empty: for none. */
export const offeredHarnesses = (
  config: SettingsConfig & Pick<ApiConfig, 'YOKE_SIGN_IN_URL'>,
  settings: ResolvedSettings,
): HarnessKind[] =>
  settings['connector.allowHarness'].value && config.YOKE_SIGN_IN_URL !== undefined
    ? registeredHarnessKinds().filter(
        (kind) => offersHarness(config, kind) && getHarnessAdapter(kind).serverSignIns !== undefined,
      )
    : [];

/** How a person is signed in for the sessions of each harness. */
export async function harnessViews(
  trx: Trx,
  tenant: TenantScope,
  { id: connectorId, harnesses, name, url }: Pick<Connector, 'id' | 'harnesses' | 'name' | 'url'>,
  userId: string,
): Promise<ConnectorHarnessView[] | null> {
  if (harnesses === null) return null;
  const views: ConnectorHarnessView[] = [];
  for (const harness of harnesses) {
    const signIn = await getConnectorHarnessSignIn(trx, tenant, { connectorId, userId, harness });
    const callbackPath = getHarnessAdapter(harness).serverSignIns?.callbackPath?.({ name, url: url ?? '' });
    views.push({
      harness,
      status: !signIn ? 'signed_out' : signIn.endedAt ? 'sign_in_again' : 'signed_in',
      signedInAt: signIn?.signedInAt.toISOString() ?? null,
      ...(callbackPath !== undefined && { callbackPath }),
    });
  }
  return views;
}

const isReadOnly = ({ definition }: StoredTool): boolean => {
  const { annotations } = definition;
  return typeof annotations === 'object' && annotations !== null && 'readOnlyHint' in annotations
    ? annotations.readOnlyHint === true
    : false;
};

type Held = Pick<Session, 'id' | 'harness' | 'ownerUserId'>;

/** Those of the session that its harness could connect to. */
const ofSession = async (trx: Trx, tenant: TenantScope, session: Held): Promise<HarnessConnector[]> =>
  (await listSessionConnectors(trx, tenant, session.id)).filter(isForHarness);

/** What the tools of these connectors may do now, for the harness that decides about its own calls. */
export async function harnessToolRules(
  trx: Trx,
  tenant: TenantScope,
  session: Held,
  mode: PermissionMode,
): Promise<ToolRule[]> {
  const rules: ToolRule[] = [];
  for (const connector of await ofSession(trx, tenant, session)) {
    const { id: connectorId, name, policy, tools } = connector;
    const about = { sessionId: session.id, connectorId };
    rules.push(
      ...connectorToolRules(
        {
          ...{ name, policy },
          tools: (tools ?? []).map((tool) => ({ name: tool.name, readOnly: isReadOnly(tool) })),
          rules: await getConnectorToolRules(trx, tenant, { connectorId, userId: session.ownerUserId }),
          allowedForSession: await listToolsAllowedForSession(trx, tenant, about),
        },
        mode,
      ),
    );
  }
  return rules;
}

/** What was read for a turn, by connector. */
export type HarnessAccessRead = ReadonlyMap<string, HarnessAccess>;
/** What has to be read first, with no transaction open. */
export interface HarnessAccessPlan {
  userId: string;
  harness: HarnessKind;
  connectors: readonly { id: string; name: string; url: string }[];
}

/** One after the other would make a turn wait for the sum of them. */
export async function readHarnessAccess(
  deps: AccessDeps,
  tenant: TenantScope,
  { userId, harness, connectors }: HarnessAccessPlan,
  context: Record<string, string>,
): Promise<HarnessAccessRead> {
  const read = connectors.map(async ({ id: connectorId, name, url }) => {
    const access = await freshAccess(
      deps,
      tenant,
      { connectorId, userId, harness },
      { server: { name, url }, context },
    );
    return [connectorId, access] as const;
  });
  return new Map(await Promise.all(read));
}

interface ConnectorsForTurn {
  connectors: TurnConnector[];
  found: Required<Availability>;
}

/** What a turn gets of them, and what it goes without. `takes`: the runtime knows of them. */
export async function harnessConnectorsForTurn(
  trx: Trx,
  tenant: TenantScope,
  {
    session,
    settings,
    takes,
    read,
  }: { session: Held; settings: ResolvedSettings; takes: boolean; read: HarnessAccessRead | undefined },
): Promise<ConnectorsForTurn | { access: HarnessAccessPlan }> {
  const { harness, ownerUserId: userId } = session;
  const connectors: TurnConnector[] = [];
  const missing: UnavailableResource[] = [];
  const given: ResourceRef[] = [];
  const wanted: HarnessConnector[] = [];
  for (const connector of await ofSession(trx, tenant, session)) {
    const { id, name, url, displayName } = connector;
    const resource = { kind: 'connector', id, name: displayName } as const;
    const problem = whyNot(connector, { harness, settings, takes });
    if (problem) {
      missing.push({ ...resource, ...problem });
      continue;
    }
    if (connector.auth === 'none') {
      connectors.push({ id, name, url, credential: null, version: 0, expiresAt: null });
      given.push(resource);
      continue;
    }
    const signIn = await getConnectorHarnessSignIn(trx, tenant, { connectorId: id, userId, harness });
    const access = read?.get(id);
    // Also where nobody ever signed in: unlike the gateway, this server cannot tell the agent itself.
    if (!signIn || access?.state === 'signed_out') {
      missing.push({ ...resource, code: 'sign_in_required', reason: 'you are not signed in to it' });
      continue;
    }
    if (signIn.endedAt) {
      missing.push({ ...resource, code: 'sign_in_required', reason: 'its sign-in has ended' });
      continue;
    }
    if (access?.version !== signIn.version) wanted.push(connector);
    else if (access.state === 'unavailable') {
      missing.push({ ...resource, code: 'unavailable', reason: access.error });
    } else if (access.state === 'ok') {
      const { version, credential } = access;
      const expiresAt = access.expiresAt?.toISOString() ?? null;
      connectors.push({ id, name, url, credential, version, expiresAt });
      given.push(resource);
    }
  }
  if (wanted.length > 0) return { access: { userId, harness, connectors: wanted } };
  // Whether the harness connects this time, only the machine can say.
  const before = await listSessionUnavailable(trx, tenant, session.id);
  const isOpen = ({ id }: ResourceRef) => before.some((one) => one.kind === 'connector' && one.id === id);
  return {
    connectors,
    found: { missing, working: given.filter((one) => !isOpen(one)), unknown: given.filter(isOpen) },
  };
}

function whyNot(
  { disabledAt, harnesses }: HarnessConnector,
  { harness, settings, takes }: { harness: HarnessKind; settings: ResolvedSettings; takes: boolean },
): Pick<UnavailableResource, 'code' | 'reason'> | null {
  if (disabledAt) return { code: 'disabled', reason: 'it is disabled' };
  if (!settings['connector.allowHarness'].value) {
    return { code: 'not_allowed', reason: 'connectors of the harness are turned off here' };
  }
  if (!harnesses.includes(harness) || !getHarnessAdapter(harness).serverSignIns) {
    return { code: 'not_allowed', reason: 'it is for another harness' };
  }
  return takes ? null : { code: 'unavailable', reason: 'the machine of this session is too old for it' };
}

/**
 * What the harness says about the connectors that it was given. Returns the events to store for it, if it is
 * news. Hold the session's lock.
 */
export async function recordHarnessConnectors(
  trx: Trx,
  tenant: TenantScope,
  {
    session,
    turnId,
    missing,
    now,
  }: { session: Held; turnId: string; missing: ConnectorsReported['missing']; now: Date },
): Promise<StoredSessionEvent[]> {
  const { id: sessionId, harness, ownerUserId: userId } = session;
  const before = await listSessionUnavailable(trx, tenant, sessionId);
  const found: Required<Availability> = { missing: [], working: [], unknown: [] };
  const settled = new Set<string>();
  for (const connector of await ofSession(trx, tenant, session)) {
    const { id, displayName: name, auth, disabledAt, harnesses } = connector;
    if (disabledAt || !harnesses.includes(harness)) continue;
    const signIn =
      auth === 'none'
        ? undefined
        : await getConnectorHarnessSignIn(trx, tenant, { connectorId: id, userId, harness });
    const said = missing.find((one) => one.id === id);
    // One that it was not given is none of its business.
    if (auth !== 'none' && !signIn) continue;
    if (signIn?.endedAt && !said) continue;
    settled.add(id);
    const resource = { kind: 'connector', id, name } as const;
    if (said) found.missing.push({ ...resource, code: said.code, reason: said.reason });
    else found.working.push(resource);
  }
  found.unknown = before.filter(({ kind, id }) => kind !== 'connector' || !settled.has(id));
  return (await changesOf(trx, tenant, { sessionId, turnId, found, now })).events;
}

/** The connector that a call of the harness is for, and whether an answer may count for more than this call. */
export async function connectorOfCall(
  trx: Trx,
  tenant: TenantScope,
  session: Held,
  { server, tool }: { server: string; tool: string },
): Promise<{ id: string; tool: string; rememberable: boolean } | undefined> {
  const connector = (await ofSession(trx, tenant, session)).find(({ name }) => name === server);
  if (!connector) return undefined;
  const { id, policy } = connector;
  // Harnesses write some characters of a name as others.
  const written = (name: string) => name.replace(/[^\w-]/g, '_');
  const known = (connector.tools ?? []).find(({ name }) => name === tool || written(name) === tool);
  const name = known?.name ?? tool;
  const rules = await getConnectorToolRules(trx, tenant, { connectorId: id, userId: session.ownerUserId });
  const { locked } = decideTool({
    policy,
    readOnly: known ? isReadOnly(known) : false,
    connectorRule: rules.connector.get(name),
    userRule: rules.user.get(name),
  });
  return { id, tool: name, rememberable: !locked };
}

/**
 * Puts a call to one of them into the audit log, as far as the harness tells of it. The gateway writes the same
 * before each call that it makes; here the call is over already, and a machine could have left it out.
 */
export async function auditHarnessCall(
  trx: Trx,
  tenant: TenantScope,
  session: Held,
  {
    turnId,
    result: { callId, ok, error },
    now,
  }: { turnId: string; result: Extract<StoredSessionEvent, { type: 'tool.completed' }>; now: Date },
): Promise<void> {
  const connectors = await ofSession(trx, tenant, session);
  const call = connectors.length > 0 ? await getToolRequest(trx, tenant, { turnId, callId }) : undefined;
  const connector = call && connectors.find(({ name }) => name === call.connector);
  if (!connector) return;
  await appendAudit(trx, tenant, {
    at: now,
    actorUserId: session.ownerUserId,
    actorKind: 'runtime',
    action: 'connector.call',
    targetType: 'connector',
    targetId: connector.id,
    outcome: ok ? 'ok' : isToolDenial(error) ? 'denied' : 'failed',
    detail: { sessionId: session.id, turnId, connector: connector.name, tool: call.tool, via: 'harness' },
  });
}
