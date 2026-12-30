import type { AccessEndReason, AccessKind, Session } from '@yoke/contracts';
import {
  type Db,
  getAccessGrant,
  getCurrentMachine,
  getMembershipRole,
  getSession,
  type StoredGrant,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { accessEnd, type AccessRequest, type Actor, canAccessSession } from '@yoke/domain';
import type { ApiConfig } from '../config.ts';
import { loadSettings } from '../settings.ts';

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
    viewOnly = false,
  }: { actor: Actor; session: Session; kind: AccessKind; port?: number | null; viewOnly?: boolean },
) {
  const machine = await getCurrentMachine(trx, tenant, session.id);
  const settings = await loadSettings(trx, tenant, config, { projectId: session.projectId });
  return { actor, session, machine, settings, kind, port, viewOnly } satisfies AccessRequest;
}

export interface Standing {
  /** Why the access has to end now. */
  end: AccessEndReason | null;
  /** Whether what is typed keeps the machine awake. For a desktop: that somebody has it open. */
  inputIsActivity: boolean;
  /** How long a desktop may stay open without somebody who uses it. */
  desktopIdleMs?: number;
}

/** Whether an open grant may go on, judged from the database as it is now. */
export async function standingOf(
  { db, config }: { db: Db; config: ApiConfig },
  tenant: TenantScope,
  held: StoredGrant,
  { signedIn, now }: { signedIn: boolean; now: () => Date },
): Promise<Standing> {
  const role = await getMembershipRole(db, { ...tenant, userId: held.userId });
  return withTenant(db, tenant, async (trx) => {
    const grant = await getAccessGrant(trx, tenant, held.id);
    const session = await getSession(trx, tenant, held.sessionId);
    if (!grant || !session) throw new Error(`access grant ${held.id} is missing`);
    const actor = role && { userId: held.userId, role };
    const request =
      actor &&
      (await accessRequest(trx, tenant, config, {
        actor,
        session,
        kind: grant.kind,
        port: grant.port,
        viewOnly: grant.viewOnly,
      }));
    const settings = request?.settings;
    // Whoever watches the session of somebody else is not at work in it.
    const isAtWork = actor !== undefined && canAccessSession(actor, session, 'session.access');
    return {
      end: accessEnd({ now: now(), grant, signedIn, request }),
      inputIsActivity:
        grant.kind === 'desktop'
          ? isAtWork && (settings?.['access.desktopIsActivity'].value ?? false)
          : (settings?.['access.terminalInputIsActivity'].value ?? false),
      ...(settings && { desktopIdleMs: settings['access.desktopIdleSeconds'].value * 1_000 }),
    };
  });
}
