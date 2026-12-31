import type { AccessKind, AccessRefusal, Session } from '@yoke/contracts';
import { listOpenAccessGrants, lockSession, type Machine, type StoredGrant } from '@yoke/db';
import {
  ACCESS_SWITCHES,
  accessExpiry,
  accessRefusal,
  MAX_OPEN_GRANTS,
  type ResolvedSettings,
} from '@yoke/domain';
import { appendUserAction } from '../audit.ts';
import type { ApiConfig } from '../config.ts';
import { ApiError } from '../http/errors.ts';
import { type Action, readableSession, stayMember } from '../http/tenant.ts';
import { refusedBy } from '../settings.ts';
import { describeGrant } from './hub.ts';
import { accessRequest } from './policy.ts';

type Call = Pick<Action, 'trx' | 'ctx' | 'now'>;

export interface Wanted {
  kind: AccessKind;
  port: number | null;
  isPublic?: boolean;
  viewOnly?: boolean;
  /** SSH with a one-time name. */
  byName?: boolean;
}

const WORDS: Record<AccessKind, { off: string; cannot: string }> = {
  terminal: { off: 'the web terminal is', cannot: 'offer a terminal' },
  port: { off: 'port forwarding is', cannot: 'forward ports' },
  page: { off: 'port forwarding is', cannot: 'forward ports' },
  ssh: { off: 'SSH is', cannot: 'offer SSH' },
  exec: { off: 'SSH is', cannot: 'offer SSH' },
  desktop: { off: 'the desktop is', cannot: 'show a desktop' },
};

/** In the audit log, when a one-time name was not given out, or did not let somebody in. */
export const NAME_REFUSED = 'access.ssh_name_refused';

/** Tells somebody why they may not open access, in words. */
export function refused(
  refusal: AccessRefusal,
  sessionId: string,
  { kind, port, viewOnly }: Wanted,
  settings: ResolvedSettings,
): ApiError {
  const denial = {
    permission: 'session.access',
    targetType: 'session',
    targetId: sessionId,
    detail: { kind, ...(port !== null && { port }), refusal },
  } as const;
  switch (refusal) {
    case 'permission':
      return new ApiError('forbidden', 'your role does not allow session.access', { denial });
    case 'not_owner':
      return new ApiError('forbidden', 'only the owner of a session can reach its machine', { denial });
    case 'disabled': {
      const switches = ACCESS_SWITCHES[kind];
      const off = switches.find((one) => !settings[one].value);
      if (kind === 'desktop' && !viewOnly && !off) {
        const control = 'access.desktopControl';
        const message = 'the desktop can only be watched here';
        return refusedBy('not_allowed_by_policy', message, control, settings[control]);
      }
      const key = off ?? switches[0];
      return refusedBy('not_allowed_by_policy', `${WORDS[kind].off} turned off here`, key, settings[key]);
    }
    case 'names_off': {
      const key = 'access.sshNamesEnabled';
      const message = 'one-time SSH names are turned off; add an SSH key in your settings';
      const { details } = refusedBy('not_allowed_by_policy', message, key, settings[key]);
      return new ApiError('not_allowed_by_policy', message, {
        ...(details && { details }),
        denial: { ...denial, action: NAME_REFUSED },
      });
    }
    case 'public_not_allowed': {
      const key = 'access.publicPortsEnabled';
      return refusedBy('not_allowed_by_policy', 'ports may not be made public here', key, settings[key]);
    }
    case 'port_not_allowed': {
      const key = 'access.allowedPorts';
      const allowed = settings[key];
      return refusedBy('not_allowed_by_policy', `port ${String(port)} is not allowed`, key, allowed, {
        allowed: allowed.value,
      });
    }
    case 'session_ended':
      return new ApiError('session_closed', 'the session has ended');
    case 'machine_not_running':
      return new ApiError('machine_not_running', 'the machine of the session is not running');
    case 'not_supported':
      return new ApiError('not_supported_by_machine', `this machine cannot ${WORDS[kind].cannot}`);
    case 'not_configured':
      return new ApiError(
        'not_implemented',
        `this installation has no address for ${kind === 'ssh' ? 'SSH' : 'pages of a machine'}`,
      );
  }
}

export interface Allowed {
  session: Session;
  machine: Machine;
  settings: ResolvedSettings;
  open: StoredGrant[];
  expiresAt: Date;
}

/** What access needs that the caller may open now. Throws why not. Holds the session's lock. */
export async function allowAccess(
  call: Call,
  config: ApiConfig,
  sessionId: string,
  wanted: Wanted,
): Promise<Allowed> {
  const { trx, ctx, now } = call;
  await stayMember(call);
  // Locked, so that grants are counted one by one.
  await lockSession(trx, ctx, sessionId);
  const session = await readableSession(call, sessionId);
  const asked = await accessRequest(trx, ctx, config, { actor: ctx, session, ...wanted });
  const refusal = accessRefusal(asked) ?? unconfigured(config, wanted.kind);
  if (refusal) throw refused(refusal, session.id, wanted, asked.settings);
  const { machine, settings } = asked;
  if (!machine) throw new Error('access was allowed without a machine');
  const open = await listOpenAccessGrants(trx, ctx, { sessionId: session.id, now });
  if (open.length >= MAX_OPEN_GRANTS) {
    throw new ApiError(
      'conflict',
      `this session already has ${String(open.length)} open terminals, ports and desktops`,
    );
  }
  const expiresAt = accessExpiry(now, settings['access.maxGrantSeconds'].value, machine.lifetimeDeadlineAt);
  return { session, machine, settings, open, expiresAt };
}
export const unconfigured = (config: ApiConfig, kind: AccessKind): AccessRefusal | null =>
  (kind === 'page' && config.YOKE_PORTS_URL === undefined) ||
  (kind === 'ssh' && config.YOKE_SSH_URL === undefined)
    ? 'not_configured'
    : null;

export const auditOpened = ({ trx, ctx, now }: Call, session: Session, grant: StoredGrant) =>
  appendUserAction(
    trx,
    {
      ...ctx,
      action: 'access.opened',
      target: { type: 'session', id: session.id },
      detail: {
        ...describeGrant(grant),
        expiresAt: grant.expiresAt.toISOString(),
        ownSession: session.ownerUserId === ctx.userId,
      },
    },
    now,
  );
