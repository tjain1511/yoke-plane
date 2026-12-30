export type RemovalBlocker = 'machines' | 'turns' | 'webhooks' | 'settings';

/** What refers to a provider profile. */
export interface RemovalFacts {
  /** Of any of its versions, paused ones included. */
  liveMachines: number;
  /** Queued or running, in its sessions. */
  openTurns: number;
  /** Names of the webhooks that were not removed. */
  webhooks: string[];
  /** Settings that name it as the default or an allowed profile, for a person to read. */
  settings: string[];
  /** Whether history refers to it: a session, machine, usage record or webhook, also a removed one. */
  referenced: boolean;
  everHadMachine: boolean;
}

export type RemovalDecision =
  | { do: 'refuse'; blockers: RemovalBlocker[] }
  /** Delete its rows. */
  | { do: 'erase' }
  /** Keep its rows for the history, and revoke its credentials at once. */
  | { do: 'remove' }
  /** The same, after the provider was searched for machines that were left there. */
  | { do: 'drain' };

/** Whether a provider profile can be deleted, and how. */
export function decideRemoval(facts: RemovalFacts): RemovalDecision {
  const blockers: RemovalBlocker[] = [];
  if (facts.liveMachines > 0) blockers.push('machines');
  if (facts.openTurns > 0) blockers.push('turns');
  if (facts.webhooks.length > 0) blockers.push('webhooks');
  if (facts.settings.length > 0) blockers.push('settings');
  if (blockers.length > 0) return { do: 'refuse', blockers };
  if (!facts.referenced) return { do: 'erase' };
  return { do: facts.everHadMachine ? 'drain' : 'remove' };
}
