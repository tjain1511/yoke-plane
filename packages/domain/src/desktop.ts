import type { DesktopOffer } from '@yoke/contracts';
import { accessRefusal, type AccessRequest } from './access.ts';

/**
 * Whether somebody may open the desktop of a machine now, and how. Who may not use it can still be
 * allowed to watch.
 */
export function desktopOffer(request: Omit<AccessRequest, 'kind' | 'viewOnly'>): DesktopOffer {
  const toDrive = accessRefusal({ ...request, kind: 'desktop' });
  const refusal = toDrive === null ? null : accessRefusal({ ...request, kind: 'desktop', viewOnly: true });
  return {
    available: refusal === null,
    refusal,
    mayDrive: toDrive === null,
    watchFirst: request.settings['access.desktopControl'].value !== 'drive',
  };
}

/** How often an open desktop says that the machine is in use. */
export const DESKTOP_ACTIVITY_MS = 30_000;
