import type { ResourceKind, TurnStart } from '@yoke/contracts';

const WHAT: Record<ResourceKind, string> = {
  connection: 'the connection',
  connector: 'the connector',
  skill: 'the skill',
  plugin: 'the plugin',
  git_account: 'the git account for',
};

/**
 * What the turn has to do without, so that the agent can say so instead of guessing why something fails. With
 * every message for as long as it is so: the agent may have forgotten the first one.
 */
export function unavailableNote({
  input,
  unavailable = [],
  availableAgain = [],
}: Pick<TurnStart, 'input' | 'unavailable' | 'availableAgain'>): string | undefined {
  // A harness only takes its own commands at the start of a message. The next one is as good.
  if (input.startsWith('/')) return undefined;
  const lines = unavailable.map(
    ({ kind, name, reason }) => `This turn started without ${WHAT[kind]} "${name}": ${reason}.`,
  );
  if (unavailable.length > 0) {
    lines.push(
      'Its variables, tools or files are missing. Go on without it where that is possible. Where it is needed, say that it is unavailable and why, and do not look for another way to the same access.',
    );
  }
  if (availableAgain.length > 0) {
    lines.push(`Available again: ${availableAgain.map((name) => `"${name}"`).join(', ')}.`);
  }
  if (lines.length === 0) return undefined;
  return `[Environment of this session, not written by the person: ${lines.join(' ')}]`;
}
