import { describe, expect, it } from 'vitest';
import { decideRemoval, type RemovalFacts } from './index.ts';

const facts = (over: Partial<RemovalFacts> = {}): RemovalFacts => ({
  liveMachines: 0,
  openTurns: 0,
  webhooks: [],
  settings: [],
  referenced: true,
  everHadMachine: true,
  ...over,
});

describe('removing a provider profile', () => {
  it.each<[string, Partial<RemovalFacts>]>([
    ['machines', { liveMachines: 1 }],
    ['turns', { openTurns: 1 }],
    ['webhooks', { webhooks: ['Deploys'] }],
    ['settings', { settings: ['Default provider profile (organization)'] }],
  ])('is refused because of %s alone', (blocker, over) => {
    expect(decideRemoval(facts(over))).toEqual({ do: 'refuse', blockers: [blocker] });
  });

  it('names everything that is in the way', () => {
    const all = { liveMachines: 2, openTurns: 1, webhooks: ['a'], settings: ['b'] };
    expect(decideRemoval(facts(all))).toEqual({
      do: 'refuse',
      blockers: ['machines', 'turns', 'webhooks', 'settings'],
    });
  });

  it('is refused by a setting even when nothing else ever used the profile', () => {
    const unused = { referenced: false, everHadMachine: false, settings: ['a'] };
    expect(decideRemoval(facts(unused))).toEqual({ do: 'refuse', blockers: ['settings'] });
  });

  it('erases what nothing refers to, and cleans up only where a machine was requested', () => {
    expect(decideRemoval(facts({ referenced: false, everHadMachine: false }))).toEqual({ do: 'erase' });
    expect(decideRemoval(facts({ everHadMachine: false }))).toEqual({ do: 'remove' });
    expect(decideRemoval(facts())).toEqual({ do: 'drain' });
  });
});
