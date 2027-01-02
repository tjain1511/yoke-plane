import type {
  PackagesReported,
  ResourceRef,
  Session,
  StoredSessionEvent,
  UnavailableResource,
} from '@yoke/contracts';
import {
  appendAudit,
  appendEvent,
  changeSessionUnavailable,
  credentialHolder,
  getConnectorCredential,
  getGitAccount,
  getSessionRepositories,
  listSessionConnectors,
  listSessionPlugins,
  listSessionSkills,
  listSessionUnavailable,
  type TenantScope,
  type Trx,
} from '@yoke/db';
import { type Availability, availabilityChange, type AvailabilityChange } from '@yoke/domain';
import { needsReconnect } from './git-repositories.ts';

/** Collects what the parts of a turn say about themselves. */
export function together(...parts: readonly Availability[]): Required<Availability> {
  return {
    missing: parts.flatMap(({ missing }) => missing),
    working: parts.flatMap(({ working }) => working),
    unknown: parts.flatMap(({ unknown = [] }) => unknown),
  };
}

/** Whether one of the session's own things can be used, or why not. */
const sort = (
  entries: readonly (ResourceRef & { problem: Pick<UnavailableResource, 'code' | 'reason'> | null })[],
): Availability => ({
  missing: entries.flatMap(({ problem, ...resource }) => (problem ? { ...resource, ...problem } : [])),
  working: entries.flatMap(({ problem, ...resource }) => (problem ? [] : resource)),
});

/**
 * Connectors whose sign-in ended, or that were disabled. One that the person chose and never signed in to is
 * not in it: nothing stopped working, and the session says where to sign in. One that a plugin needs is: the
 * plugin does not work without it, and nobody chose the connector.
 */
export async function connectorsForTurn(
  trx: Trx,
  tenant: TenantScope,
  session: Pick<Session, 'id' | 'ownerUserId'>,
): Promise<Availability> {
  const entries: Parameters<typeof sort>[0][number][] = [];
  for (const connector of await listSessionConnectors(trx, tenant, session.id)) {
    // `harnessConnectorsForTurn` knows about these.
    if (connector.harnesses !== null) continue;
    const { id, displayName: name, auth, disabledAt, requiredBy } = connector;
    const [needing] = requiredBy;
    const holder = credentialHolder(connector, session.ownerUserId);
    const stored =
      auth === 'none' ? undefined : await getConnectorCredential(trx, tenant, { connectorId: id, holder });
    const problem = disabledAt
      ? ({ code: 'disabled', reason: 'it is disabled' } as const)
      : stored?.signInRequired
        ? ({ code: 'sign_in_required', reason: 'its sign-in has expired' } as const)
        : needing && auth !== 'none' && !stored
          ? ({
              code: 'sign_in_required',
              reason: `the plugin "${needing.name}" needs it, and nobody has signed in to it`,
            } as const)
          : null;
    entries.push({ kind: 'connector', id, name, problem });
  }
  return sort(entries);
}

/** The git accounts of the session's repositories, each by the repository that it is for. */
export async function gitAccountsForTurn(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  now: Date,
): Promise<Availability> {
  const held = (await getSessionRepositories(trx, tenant, [sessionId])).get(sessionId) ?? [];
  const entries: Parameters<typeof sort>[0][number][] = [];
  for (const { id, fullName: name, usesAccount, accountId } of held) {
    if (!usesAccount) continue;
    const account = accountId === null ? undefined : await getGitAccount(trx, tenant, accountId);
    const reason =
      !account || account.revokedAt
        ? 'it was disconnected'
        : needsReconnect(account, now)
          ? 'its access has ended, and it has to be connected again'
          : null;
    const problem = reason === null ? null : ({ code: 'sign_in_required', reason } as const);
    entries.push({ kind: 'git_account', id, name, problem });
  }
  return sort(entries);
}

/**
 * Notes what a turn starts without, and says it in the conversation where that is news. Returns what changed.
 * Hold the session lock.
 */
export async function recordAvailability(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, found, now }: { sessionId: string; turnId: string; found: Availability; now: Date },
): Promise<AvailabilityChange> {
  const { change, events } = await changesOf(trx, tenant, { sessionId, turnId, found, now });
  for (const event of events) await appendEvent(trx, tenant, { sessionId, event });
  return change;
}

/** The same, with the events to store for it. */
export async function changesOf(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, turnId, found, now }: { sessionId: string; turnId: string; found: Availability; now: Date },
): Promise<{ change: AvailabilityChange; events: StoredSessionEvent[] }> {
  const before = await listSessionUnavailable(trx, tenant, sessionId);
  const change = availabilityChange(before, found);
  const { lost, regained, forgotten } = change;
  const over = [...regained, ...forgotten];
  await changeSessionUnavailable(trx, tenant, { sessionId, missing: found.missing, over, now });
  const events: StoredSessionEvent[] = [];
  for (const { kind, id, name, ...problem } of [
    ...lost,
    ...regained.map((one) => ({ ...one, code: null, reason: null })),
  ]) {
    const resource = { kind, id, name };
    const { code, reason } = problem;
    events.push({
      ...{ v: 1, type: 'resource.changed', turnId, resource },
      problem: code === null ? null : { code, reason },
    });
    await appendAudit(trx, tenant, {
      at: now,
      actorUserId: null,
      actorKind: 'system',
      action: code === null ? 'session.available_again' : 'session.started_without',
      targetType: 'session',
      targetId: sessionId,
      outcome: 'ok',
      // Without the name: a personal one is nobody else's business.
      detail: { turnId, kind, id, ...(code !== null && { code, reason }) },
    });
  }
  return { change, events };
}

/**
 * What a machine could not put in place of the skills and plugins of a turn. Returns the events to store for
 * it, if it is news.
 */
export async function recordPackages(
  trx: Trx,
  tenant: TenantScope,
  {
    sessionId,
    turnId,
    missing,
    now,
  }: { sessionId: string; turnId: string; missing: PackagesReported['missing']; now: Date },
): Promise<StoredSessionEvent[]> {
  const held: ResourceRef[] = [
    ...(await listSessionSkills(trx, tenant, sessionId)).map(({ id, name }) => ({
      ...({ kind: 'skill', id, name } as const),
    })),
    ...(await listSessionPlugins(trx, tenant, sessionId)).map(({ id, name }) => ({
      ...({ kind: 'plugin', id, name } as const),
    })),
  ];
  const before = await listSessionUnavailable(trx, tenant, sessionId);
  // Only what the machine was given. The others were settled when the turn was sent.
  const settled = before.filter(({ code }) => code !== 'unavailable');
  const isSettled = ({ kind, id }: ResourceRef) => settled.some((one) => one.kind === kind && one.id === id);
  const given = held.filter((one) => !isSettled(one));
  const reasonOf = ({ kind, name }: ResourceRef) =>
    missing.find((one) => one.kind === kind && one.name === name)?.reason;
  const found: Availability = {
    missing: given.flatMap((one) => {
      const reason = reasonOf(one);
      return reason === undefined ? [] : { ...one, code: 'unavailable', reason };
    }),
    working: given.filter((one) => reasonOf(one) === undefined),
    unknown: before.filter((one) => isSettled(one) || (one.kind !== 'skill' && one.kind !== 'plugin')),
  };
  return (await changesOf(trx, tenant, { sessionId, turnId, found, now })).events;
}

/**
 * What the control plane knows about the skills or plugins of a turn. Whether the machine got one that it did
 * not get the last time, only the machine can say.
 */
export async function packagesForTurn(
  trx: Trx,
  tenant: TenantScope,
  kind: 'skill' | 'plugin',
  {
    sessionId,
    given,
    refused,
  }: {
    sessionId: string;
    given: readonly { id: string; name: string }[];
    refused: readonly { id: string; name: string; disabledAt: Date | null }[];
  },
): Promise<Required<Availability>> {
  const before = (await listSessionUnavailable(trx, tenant, sessionId)).filter(
    (one) => one.kind === kind && one.code === 'unavailable',
  );
  const refs = given.map(({ id, name }) => ({ kind, id, name }));
  const isOpen = ({ id }: { id: string }) => before.some((one) => one.id === id);
  return {
    missing: refused.map(({ id, name, disabledAt }) => ({
      ...{ kind, id, name },
      ...(disabledAt
        ? ({ code: 'disabled', reason: 'it is disabled' } as const)
        : ({ code: 'not_allowed', reason: 'it is not allowed in this session any more' } as const)),
    })),
    working: refs.filter((one) => !isOpen(one)),
    unknown: refs.filter(isOpen),
  };
}
