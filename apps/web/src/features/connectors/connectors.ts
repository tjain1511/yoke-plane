import type {
  ConnectorAuth,
  ConnectorScope,
  ConnectorToolView,
  ConnectorTransport,
  ConnectorView,
  HarnessKind,
  SessionConnectorView,
  ToolEffect,
} from '@yoke/contracts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';

export const TRANSPORT_NAMES: Record<ConnectorTransport, string> = {
  http: 'HTTP',
  stdio: 'Command on the gateway',
};

export const AUTH_NAMES: Record<ConnectorAuth, string> = {
  none: 'No sign-in',
  bearer_token: 'Bearer token',
  static_header: 'Header with a key',
  oauth: 'OAuth',
};

export const SCOPE_NAMES: Record<ConnectorScope, string> = {
  organization: 'Shared',
  personal: 'Personal',
};

export const EFFECT_NAMES: Record<ToolEffect, string> = {
  allow: 'Allow',
  ask: 'Ask',
  deny: 'Deny',
};

/** Where the effect of a tool comes from. */
export const DECIDED_BY: Record<ConnectorToolView['decidedBy'], string> = {
  default: 'Default of the connector',
  read_only: 'Read-only tools are allowed',
  connector: 'Rule for this tool',
  user: 'Your own rule',
};

const STRICTNESS: Record<ToolEffect, number> = { allow: 0, ask: 1, deny: 2 };
/** Under a lock a person can only make a rule stricter for themselves; the API decides the same way. */
export const isStricter = (effect: ToolEffect, than: ToolEffect) => STRICTNESS[effect] > STRICTNESS[than];

export const saysReadOnly = ({ annotations }: Pick<ConnectorToolView, 'annotations'>): boolean =>
  annotations?.['readOnlyHint'] === true;

const names = new Intl.ListFormat('en', { type: 'conjunction' });
export const harnessNames = (harnesses: readonly { harness: HarnessKind }[]): string =>
  names.format(harnesses.map(({ harness }) => HARNESS_NAMES[harness]));

type Usable = Pick<ConnectorView, 'status' | 'needsCredential' | 'credentialMode' | 'auth' | 'harnesses'>;
/** Why the agent of the person could not use it in a new session, or null. With `harness`: in one with it. */
export function connectorProblem(
  { status, needsCredential, credentialMode, auth, harnesses }: Usable,
  harness?: HarnessKind,
): string | null {
  if (status === 'disabled') return 'disabled';
  if (harnesses && harness) {
    const signIn = harnesses.find((one) => one.harness === harness);
    if (!signIn) return `only for ${harnessNames(harnesses)}`;
    return auth !== 'none' && signIn.status !== 'signed_in' ? 'needs you to sign in' : null;
  }
  if (!needsCredential) return null;
  if (auth === 'oauth') {
    return credentialMode === 'shared' ? 'an administrator has to sign in' : 'needs you to sign in';
  }
  return credentialMode === 'shared' ? 'needs a credential from an administrator' : 'needs your credential';
}

/** How the server of the platform's gateway is called in every harness. */
const GATEWAY_SERVER = 'yoke';
const SEPARATOR = '__';
/** A name that was too long or had unusual characters is cut and ends like this. */
const HASHED = /_[0-9a-f]{8}$/;

export interface ToolLabel {
  connector: string;
  tool: string | null;
}
export type ConnectorNames = ReadonlyMap<string, string>;

export const connectorNames = (
  ...lists: (readonly Pick<SessionConnectorView, 'name' | 'displayName'>[] | undefined)[]
): ConnectorNames =>
  new Map(lists.flatMap((list = []) => list.map(({ name, displayName }) => [name, displayName] as const)));

/** The connector and the tool behind a call that a harness reports, when its name tells. */
export function toolLabel({ connector, tool }: ToolLabel, names: ConnectorNames): ToolLabel {
  if (connector !== GATEWAY_SERVER || tool === null) {
    return { connector: names.get(connector) ?? connector, tool };
  }
  const end = tool.indexOf(SEPARATOR);
  const displayName = end > 0 ? names.get(tool.slice(0, end)) : undefined;
  if (displayName === undefined || HASHED.test(tool)) return { connector, tool };
  return { connector: displayName, tool: tool.slice(end + SEPARATOR.length) };
}

/** Whether a reported call is one that the gateway asks about: it knows the tool by its own name. */
export function isGatewayCall(call: ToolLabel, asked: { connector: string; tool: string }): boolean {
  if (call.connector !== GATEWAY_SERVER || call.tool === null) return false;
  const prefix = asked.connector + SEPARATOR;
  return call.tool === prefix + asked.tool || (call.tool.startsWith(prefix) && HASHED.test(call.tool));
}
