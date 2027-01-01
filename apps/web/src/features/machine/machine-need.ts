import type { Session } from '@yoke/contracts';

/**
 * What it takes to have a running machine in a session:
 * - `nothing`: it runs.
 * - `patience`: it is on its way.
 * - `wake`: it is paused, with its files.
 * - `start`: there is none, or it is gone.
 * Null: the session is archived, and gets none.
 */
export type MachineNeed = 'nothing' | 'patience' | 'wake' | 'start' | null;

export function needOf({ status, machine }: Pick<Session, 'status' | 'machine'>): MachineNeed {
  if (status !== 'open') return null;
  switch (machine?.status) {
    case 'running':
      return 'nothing';
    case 'pausing':
    case 'paused':
      return 'wake';
    case 'requested':
    case 'provisioning':
    case 'booting':
    case 'resuming':
      return 'patience';
    default:
      return 'start';
  }
}

/** Without a message the machine can only be paused where its provider does not destroy it instead. */
export const canPause = ({ status, machine, provider }: Session): boolean =>
  status === 'open' && machine?.status === 'running' && provider?.canPause === true;
