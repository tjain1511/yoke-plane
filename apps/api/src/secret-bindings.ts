import type { SecretBindingView, SessionSecretBindingList } from '@yoke/contracts';
import {
  type BindingSession,
  listSecretBindings,
  listSessionSecretBindings,
  type SecretBinding,
  setSessionSecretBindings,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import { bindingConflict } from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import { ApiError, notFound } from './http/errors.ts';
import { type Action, requirePermission } from './http/tenant.ts';

export const bindingView = ({
  id,
  source,
  projectId,
  mode,
  delivery,
  createdAt,
}: SecretBinding): SecretBindingView => ({
  id,
  source: {
    id: source.id,
    name: source.name,
    kind: source.config.kind,
    status: source.disabledAt ? 'disabled' : 'active',
    scope: source.ownerUserId === null ? 'organization' : 'personal',
  },
  projectId,
  mode,
  delivery,
  createdAt: createdAt.toISOString(),
});

export async function sessionBindings(
  trx: Trx,
  tenant: TenantScope,
  session: BindingSession,
): Promise<SessionSecretBindingList> {
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  const items = bindings.map((binding) => ({ ...bindingView(binding), chosen: binding.chosen }));
  return { items, nextCursor: null };
}

/**
 * Gives a session exactly these optional bindings, next to those that count for all of its project.
 * The caller owns the session, whose row is locked or new.
 */
export async function chooseSecretBindings(
  call: Action,
  session: BindingSession,
  bindingIds: readonly string[],
): Promise<void> {
  const { trx, ctx, now } = call;
  const target = { type: 'session', id: session.id };
  requirePermission(call, 'secret_source.use', target);
  const { projectId, ownerUserId: userId } = session;
  const bindings = await listSecretBindings(trx, ctx, { projectId, userId });
  const offered = new Map(bindings.map((one) => [one.id, one]));
  const before = (await listSessionSecretBindings(trx, ctx, session)).filter(({ chosen }) => chosen);
  const kept = new Set(before.map(({ id }) => id));
  const chosen: SecretBinding[] = [];
  for (const id of bindingIds) {
    const binding = offered.get(id);
    if (binding?.mode !== 'optional') throw notFound('secret binding');
    if (binding.source.disabledAt && !kept.has(id)) {
      throw new ApiError('conflict', `the connection "${binding.source.name}" is disabled`);
    }
    for (const other of chosen) {
      const both = bindingConflict(other, binding);
      if (both === null) continue;
      const names = `"${other.source.name}" and "${binding.source.name}"`;
      throw new ApiError('conflict', `the secret sources ${names} both set ${both}`);
    }
    chosen.push(binding);
  }
  const ids = new Set(bindingIds);
  const granted = bindingIds.filter((id) => !kept.has(id));
  const revoked = [...kept].filter((id) => !ids.has(id));
  if (granted.length + revoked.length === 0) return;
  await setSessionSecretBindings(trx, ctx, { sessionId: session.id, bindingIds, now });
  const detail = { granted, revoked };
  await appendUserAction(trx, { ...ctx, action: 'session.secret_bindings', target, detail }, now);
}
