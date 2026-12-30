import type { ConnectorDenialCode, PermissionMode } from '@yoke/contracts';
import {
  type Connector,
  credentialHolder,
  findGatewayToken,
  type GatewayBinding,
  getConnectorCredential,
  getConnectorToolRules,
  getMembershipRole,
  getSession,
  getTurn,
  listSessionConnectors,
  listSettingLayers,
  type StoredTool,
  type TenantScope,
  type Trx,
  type Turn,
  withTenant,
} from '@yoke/db';
import {
  can,
  connectorOfTool,
  decideInMode,
  decideTool,
  exposedToolName,
  isTurnActive,
  resolveSettings,
  type ToolDecision,
} from '@yoke/domain';
import type { Gateway } from './dependencies.ts';

/** The turn a request belongs to, and the user whose rights and credentials its calls use. */
export interface Caller extends GatewayBinding {
  /** The session's owner, whoever else may be looking at the session. */
  userId: string;
  /** The request that asked for the turn. */
  requestId: string | null;
  /** What the turn runs in, whatever the session chose since. */
  mode: PermissionMode;
}

/** What log lines about a caller name, by the names that every service uses. */
export const inLogs = ({ organizationId, sessionId, turnId, requestId }: Caller) => ({
  organizationId,
  sessionId,
  turnId,
  ...(requestId !== null && { requestId }),
});

/**
 * Who is calling, or undefined when the token gives no access to this session now. Checked for every
 * request: a token ends with its turn, its machine, and its owner's membership.
 */
export async function authenticate(
  { db, clock }: Pick<Gateway, 'db' | 'clock'>,
  { sessionId, token }: { sessionId: string; token: string },
): Promise<Caller | undefined> {
  const binding = await findGatewayToken(db, { token, now: clock.now() });
  if (binding?.sessionId !== sessionId) return undefined;
  const running = await withTenant(db, binding, async (trx) => {
    const turn = await runningTurn(trx, binding);
    return turn && { turn, session: await getSession(trx, binding, sessionId) };
  });
  if (running?.session?.status !== 'open') return undefined;
  const { turn, session } = running;
  const { requestId, permissionMode } = turn;
  // Turns from before there were modes asked.
  const caller = { ...binding, userId: session.ownerUserId, requestId, mode: permissionMode ?? 'ask' };
  return (await mayUseConnectors(db, caller)) ? caller : undefined;
}

/** Whether the owner still belongs to the organization, in a role that may use connectors. */
export async function mayUseConnectors(
  db: Gateway['db'],
  caller: Pick<Caller, 'userId' | 'organizationId'>,
): Promise<boolean> {
  const role = await getMembershipRole(db, caller);
  return role !== undefined && can(role, 'connector.use');
}

/** The caller's turn while it runs on the caller's machine. */
export async function runningTurn(trx: Trx, binding: GatewayBinding): Promise<Turn | undefined> {
  const turn = await getTurn(trx, binding, binding.turnId);
  const runs = turn?.sessionId === binding.sessionId && turn.generation === binding.generation;
  return runs && isTurnActive(turn.status) ? turn : undefined;
}

/** What the server says about a tool, as far as the gateway acts on it. */
export const isReadOnly = ({ definition }: StoredTool): boolean => {
  const { annotations } = definition;
  return (
    typeof annotations === 'object' &&
    annotations !== null &&
    'readOnlyHint' in annotations &&
    annotations.readOnlyHint === true
  );
};

export interface ExposedTool {
  /** The name the agent sees. */
  name: string;
  tool: StoredTool;
  decision: ToolDecision;
}

/** Every tool of a connector with what happens when the user's agent calls it. */
export async function decideTools(
  trx: Trx,
  tenant: TenantScope,
  connector: Connector,
  userId: string,
): Promise<ExposedTool[]> {
  const rules = await getConnectorToolRules(trx, tenant, { connectorId: connector.id, userId });
  const exposed = new Map<string, ExposedTool>();
  for (const tool of connector.tools ?? []) {
    const name = exposedToolName(connector.name, tool.name);
    // The first one wins, here and when it is called.
    if (exposed.has(name)) continue;
    const decision = decideTool({
      policy: connector.policy,
      readOnly: isReadOnly(tool),
      connectorRule: rules.connector.get(tool.name),
      userRule: rules.user.get(tool.name),
    });
    exposed.set(name, { name, tool, decision });
  }
  return [...exposed.values()];
}

/** A stored credential of a connector, without its value. */
export interface CredentialRef {
  id: string;
  secretId: string;
  version: number;
}

/**
 * The credential that calls of `userId` use, null when the connector needs none, or why there is none
 * that works.
 */
export async function findCredential(
  trx: Trx,
  tenant: TenantScope,
  connector: Connector,
  userId: string,
): Promise<CredentialRef | null | { code: 'credential_missing' | 'sign_in_required'; reason: string }> {
  if (connector.auth === 'none') return null;
  const holder = credentialHolder(connector, userId);
  const stored = await getConnectorCredential(trx, tenant, { connectorId: connector.id, holder });
  if (stored && !stored.signInRequired) {
    return { id: stored.id, secretId: stored.secretId, version: stored.credential.version };
  }
  if (connector.auth !== 'oauth') {
    const reason =
      holder === null
        ? 'the organization has no credential for the connector; an admin has to add one'
        : "the session's owner has no credential for the connector; it can be added in the settings";
    return { code: 'credential_missing', reason };
  }
  const [who, what] =
    holder === null
      ? ['the organization', 'an admin has to sign in']
      : ["the session's owner", 'they can sign in in the settings'];
  const reason = stored
    ? `the sign-in of ${who} to the connector has ended; ${what} again`
    : `${who} is not signed in to the connector; ${what}`;
  return { code: 'sign_in_required', reason };
}

/** Whether the organization lets connectors run tools without a rule and without asking at all. */
async function mayRunUnasked(trx: Trx, caller: Caller): Promise<boolean> {
  if (caller.mode !== 'auto') return false;
  const setting = resolveSettings(await listSettingLayers(trx, caller, {}))['connector.defaultEffect'];
  if (setting.lockedBy && setting.value !== 'allow') return false;
  return !Array.isArray(setting.cap) || setting.cap.includes('allow');
}

export type CallDecision =
  | {
      kind: 'refuse';
      connector: string;
      tool: string | null;
      code: ConnectorDenialCode;
      reason: string;
    }
  | {
      kind: 'allow' | 'ask';
      connector: Connector;
      tool: string;
      /** Null when the connector needs none. */
      credential: CredentialRef | null;
    }
  /** Nobody asked the connector for its tools yet, so nothing can be decided about this one. */
  | { kind: 'discover'; connector: Connector; tool: string };

/** Decides about a call from what is stored now, whatever an earlier tool list said. */
export async function decideCall(
  trx: Trx,
  caller: Caller,
  exposedName: string,
  allowed: { stdio: boolean },
): Promise<CallDecision> {
  const connectorName = connectorOfTool(exposedName);
  const refuse = (tool: string | null, code: ConnectorDenialCode, reason: string): CallDecision => ({
    kind: 'refuse',
    // Whatever the agent sent, so not longer than a name could be.
    connector: (connectorName ?? exposedName).slice(0, 100),
    tool: tool?.slice(0, 200) ?? null,
    code,
    reason,
  });
  if (connectorName === null) return refuse(null, 'unknown_tool', 'there is no such tool');
  const asked = exposedName.slice(connectorName.length + 2);

  const granted = await listSessionConnectors(trx, caller, caller.sessionId);
  const connector = granted.find(({ name }) => name === connectorName);
  // A personal connector of someone else cannot be granted. This holds if one ever is.
  if (!connector || (connector.ownerUserId !== null && connector.ownerUserId !== caller.userId)) {
    return refuse(asked, 'not_granted', 'this session has no access to the connector');
  }
  if (connector.disabledAt) return refuse(asked, 'connector_disabled', 'the connector is disabled');
  if (connector.transport === 'stdio' && !allowed.stdio) {
    return refuse(
      asked,
      'command_not_allowed',
      'connectors that run a command are turned off in this installation',
    );
  }

  const credential = await findCredential(trx, caller, connector, caller.userId);
  if (credential && 'code' in credential) return refuse(asked, credential.code, credential.reason);

  if (connector.tools === null) return { kind: 'discover', connector, tool: asked };
  const found = (await decideTools(trx, caller, connector, caller.userId)).find(
    ({ name }) => name === exposedName,
  );
  if (!found) return refuse(asked, 'unknown_tool', 'the connector has no such tool');
  const { tool, decision } = found;
  const { effect, planned } = decideInMode(decision, {
    mode: caller.mode,
    readOnly: isReadOnly(tool),
    mayAllow: await mayRunUnasked(trx, caller),
  });
  if (planned) {
    const reason = 'the session is in plan mode, and the connector does not say that this tool only reads';
    return refuse(tool.name, 'plan_mode', reason);
  }
  if (effect === 'deny') {
    // The user's own rule is theirs to change, also under a lock.
    const locked = decision.locked && decision.decidedBy !== 'user';
    return refuse(
      tool.name,
      locked ? 'policy_locked' : 'policy_denied',
      'the policy does not allow this tool',
    );
  }
  return { kind: effect, connector, tool: tool.name, credential };
}
