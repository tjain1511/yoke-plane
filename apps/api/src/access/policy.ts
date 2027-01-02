import type { AccessEndReason, AccessKind, Session } from '@yoke/contracts';
import {
  type Db,
  getAccessGrant,
  getCurrentMachine,
  getMembershipRole,
  getSession,
  isSshKeyLive,
  isWebSessionLive,
  type PageVisitor,
  type StoredGrant,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import {
  accessEnd,
  accessRefusal,
  type AccessRequest,
  type Actor,
  canAccessSession,
  type Clock,
} from '@yoke/domain';
import type { ApiConfig } from '../config.ts';
import { loadSettings } from '../settings.ts';

interface Wanted {
  kind: AccessKind;
  port?: number | null;
  isPublic?: boolean;
  /** A desktop to watch only. */
  viewOnly?: boolean;
  /** SSH with a one-time name. */
  byName?: boolean;
}

/** Everything that decides whether `actor` may reach the machine of a session now. */
export async function accessRequest(
  trx: Trx,
  tenant: TenantScope,
  config: ApiConfig,
  {
    actor,
    session,
    kind,
    port = null,
    isPublic = false,
    viewOnly = false,
    byName = false,
  }: Wanted & { actor: Actor; session: Session },
) {
  const machine = await getCurrentMachine(trx, tenant, session.id);
  const settings = await loadSettings(trx, tenant, config, { projectId: session.projectId });
  return {
    actor,
    session,
    machine,
    settings,
    kind,
    port,
    isPublic,
    viewOnly,
    byName,
  } satisfies AccessRequest;
}

export interface Standing {
  /** Why the access has to end now. */
  end: AccessEndReason | null;
  /** Whether what is typed keeps the machine awake. For a desktop: that somebody has it open. */
  inputIsActivity: boolean;
  /** How long a desktop may stay open without somebody who uses it. */
  desktopIdleMs?: number;
}

/** Whether somebody logs in to it with a name from the product. */
export const isByName = ({ kind, sshKeyId }: StoredGrant): boolean => kind === 'ssh' && sshKeyId === null;

export interface PolicyDeps {
  db: Db;
  config: ApiConfig;
  clock: Clock;
}

/** Whether an open grant may go on, judged from the database as it is now. */
export async function standingOf(
  { db, config, clock }: PolicyDeps,
  tenant: TenantScope,
  held: StoredGrant,
  {
    signedIn,
    connection,
  }: { signedIn: boolean; /** One of the ports that it leads to. */ connection?: Wanted },
): Promise<Standing> {
  const role = await getMembershipRole(db, { ...tenant, userId: held.userId });
  return withTenant(db, tenant, async (trx) => {
    const grant = await getAccessGrant(trx, tenant, held.id);
    const session = await getSession(trx, tenant, held.sessionId);
    // The session was deleted, and its grants go with it.
    if (!grant || !session) return { end: 'session_ended', inputIsActivity: false };
    const actor = role && { userId: held.userId, role };
    const wanted = connection ?? grant;
    const request =
      actor &&
      (await accessRequest(trx, tenant, config, {
        actor,
        session,
        kind: wanted.kind,
        port: wanted.port ?? null,
        isPublic: grant.isPublic,
        viewOnly: grant.viewOnly,
        // Of the login, also when one of its connections is asked about.
        byName: isByName(grant),
      }));
    const settings = request?.settings;
    // Whoever watches the session of somebody else is not at work in it.
    const isAtWork = actor !== undefined && canAccessSession(actor, session, 'session.access');
    return {
      end: accessEnd({ now: clock.now(), grant, signedIn, request }),
      inputIsActivity:
        grant.kind === 'desktop'
          ? isAtWork && (settings?.['access.desktopIsActivity'].value ?? false)
          : (settings?.['access.terminalInputIsActivity'].value ?? false),
      ...(settings && { desktopIdleMs: settings['access.desktopIdleSeconds'].value * 1_000 }),
    };
  });
}

/**
 * The same for a page or an SSH grant, which no connection holds. A page outlives the sign-in in which it
 * was opened, because others may look at it; every visitor needs a sign-in of their own. SSH ends with the
 * sign-in or the key that it came from.
 */
export async function sharedStanding(
  deps: PolicyDeps,
  tenant: TenantScope,
  grant: StoredGrant,
  connection?: Wanted,
): Promise<Standing> {
  const { db, clock } = deps;
  const { webSessionId, sshKeyId } = grant;
  const signedIn =
    grant.kind === 'page' ||
    (sshKeyId === null
      ? webSessionId !== null && (await isWebSessionLive(db, { webSessionId, now: clock.now() }))
      : await isSshKeyLive(db, sshKeyId));
  return standingOf(deps, tenant, grant, { signedIn, ...(connection && { connection }) });
}

/** Why somebody may not see a page that is not public, or null: only who could open it may look at it. */
export async function visitorEnd(
  { db, config, clock }: PolicyDeps,
  tenant: TenantScope,
  page: StoredGrant,
  { userId, webSessionId }: PageVisitor,
): Promise<AccessEndReason | null> {
  if (!(await isWebSessionLive(db, { webSessionId, now: clock.now() }))) return 'signed_out';
  const role = await getMembershipRole(db, { ...tenant, userId });
  if (!role) return 'permission_lost';
  return withTenant(db, tenant, async (trx) => {
    const session = await getSession(trx, tenant, page.sessionId);
    if (!session) return 'permission_lost';
    const actor = { userId, role };
    const request = await accessRequest(trx, tenant, config, {
      actor,
      session,
      kind: 'page',
      port: page.port,
    });
    return accessRefusal(request) === null ? null : 'permission_lost';
  });
}
