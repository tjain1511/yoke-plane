import { deliveredVariables, type SecretBindingMode, type SecretDelivery } from '@yoke/contracts';

/** A binding as far as it matters which one decides about a variable. */
export interface BindingRule {
  id: string;
  sourceId: string;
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

/** What the session chose comes first, then what is set for its project, then for the organization. */
const rank = ({ mode, projectId }: BindingRule): number =>
  mode === 'optional' ? 2 : projectId !== null ? 1 : 0;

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

/**
 * What two bindings of the same rank both decide, or null. Among those a user can choose from, this
 * matters only for the ones that are chosen together.
 */
export function bindingConflict(a: BindingRule, b: BindingRule): string | null {
  if (rank(a) !== rank(b)) return null;
  if (a.mode === 'always' && a.projectId !== b.projectId) return null;
  if (a.delivery.type === 'aws_container' || b.delivery.type === 'aws_container') {
    return a.delivery.type === b.delivery.type ? 'the keys for AWS SDKs' : null;
  }
  const variables = deliveredVariables(b.delivery);
  return Object.keys(deliveredVariables(a.delivery)).find((name) => Object.hasOwn(variables, name)) ?? null;
}
