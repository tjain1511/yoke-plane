import {
  type ConnectionKind,
  deliveredVariables,
  type SecretBindingMode,
  type SecretDelivery,
  type SecretSourceKind,
  type UnavailableCode,
} from '@yoke/contracts';
import type { ResolvedSettings } from './settings.ts';

/** A binding as far as it matters which one decides about a variable. */
export interface BindingRule {
  id: string;
  sourceId: string;
  /** The member whose own connection it is. Null when administrators set it up. */
  ownerUserId: string | null;
  /** Null when it is for the whole organization. */
  projectId: string | null;
  mode: SecretBindingMode;
  delivery: SecretDelivery;
}

export interface EffectiveSecrets {
  environment: ReadonlyMap<string, { sourceId: string; field: string }>;
  /** The source that AWS SDKs fetch keys from. */
  awsSourceId: string | null;
}

/** How many ranks there are below, for the connections of administrators and for those of members each. */
const RANKS = 3;
/**
 * What the session chose comes first, then what is set for its project, then for the organization. What
 * members add themselves never replaces what administrators decided.
 */
const rank = ({ mode, projectId, ownerUserId }: BindingRule): number =>
  (mode === 'optional' ? 2 : projectId !== null ? 1 : 0) - (ownerUserId === null ? 0 : RANKS);

/** Which source each variable comes from. Pass only the bindings that count for the session. */
export function effectiveSecrets(bindings: readonly BindingRule[]): EffectiveSecrets {
  const environment = new Map<string, { sourceId: string; field: string }>();
  let awsSourceId: string | null = null;
  // A later one replaces an earlier one. The ID only makes the order certain.
  const ordered = [...bindings].sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? 1 : -1));
  for (const { sourceId, delivery } of ordered) {
    if (delivery.type === 'aws_container') awsSourceId = sourceId;
    else {
      for (const [variable, field] of Object.entries(deliveredVariables(delivery))) {
        environment.set(variable, { sourceId, field });
      }
    }
  }
  return { environment, awsSourceId };
}

/** The private networks that a machine joins, and whether turns need them. All of them count. */
export function privateNetworks(bindings: readonly BindingRule[]): Map<string, { required: boolean }> {
  const networks = new Map<string, { required: boolean }>();
  for (const { sourceId, delivery } of bindings) {
    if (delivery.type !== 'private_network') continue;
    const required = delivery.required || networks.get(sourceId)?.required === true;
    networks.set(sourceId, { required });
  }
  return networks;
}

/** Whether turns start only with the connection of this binding. */
export function sessionsNeed(
  { required, delivery }: { required: boolean; delivery?: SecretDelivery },
  settings: Pick<ResolvedSettings, 'connections.whenUnavailable'>,
): boolean {
  const policy = settings['connections.whenUnavailable'].value;
  if (policy !== 'as_set') return policy === 'refuse';
  return required || (delivery?.type === 'private_network' && delivery.required);
}

/**
 * Whether a session may go without something that every session of its project gets. What administrators
 * set up as needed stays, and so does a choice of the session itself, which it takes back instead.
 */
export const mayLeaveOut = (
  { mode, ownerUserId, delivery }: Pick<BindingRule, 'mode' | 'ownerUserId' | 'delivery'>,
  required: boolean,
): boolean =>
  mode === 'always' &&
  (ownerUserId !== null || !(required || (delivery.type === 'private_network' && delivery.required)));

type ConnectionSettings = Pick<ResolvedSettings, 'connections.allowPersonal' | 'connections.enabledKinds'>;

export interface Problem {
  code: UnavailableCode;
  reason: string;
}

/** Why a connection gives nothing now, whatever the other side would say, or null. */
export function connectionProblem(
  { kind, disabled, personal }: { kind: SecretSourceKind; disabled: boolean; personal: boolean },
  settings: ConnectionSettings,
): Problem | null {
  if (disabled) return { code: 'disabled', reason: 'it is disabled' };
  if (personal && !settings['connections.allowPersonal'].value) {
    return { code: 'not_allowed', reason: 'the settings do not allow personal connections' };
  }
  const enabled: readonly ConnectionKind[] = settings['connections.enabledKinds'].value;
  if (kind === 'static' || enabled.includes(kind)) return null;
  return { code: 'not_allowed', reason: 'the settings do not allow connections of its kind' };
}

/**
 * What two bindings of the same rank both decide, or null. Among those a user can choose from, this
 * matters only for the ones that are chosen together.
 */
export function bindingConflict(a: BindingRule, b: BindingRule): string | null {
  if (rank(a) !== rank(b) || a.ownerUserId !== b.ownerUserId) return null;
  if (a.mode === 'always' && a.projectId !== b.projectId) return null;
  if (a.delivery.type === 'aws_container' || b.delivery.type === 'aws_container') {
    return a.delivery.type === b.delivery.type ? 'the keys for AWS SDKs' : null;
  }
  const variables = deliveredVariables(b.delivery);
  return Object.keys(deliveredVariables(a.delivery)).find((name) => Object.hasOwn(variables, name)) ?? null;
}
