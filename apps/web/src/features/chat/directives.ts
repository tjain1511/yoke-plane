export interface Directive {
  command: string;
  usage: string;
  description: string;
}

/** What the scripted harness understands; see packages/harness-adapters/README.md. */
export const DIRECTIVES: readonly Directive[] = [
  { command: '/tool', usage: '/tool <server> <tool> <json>', description: 'Calls a tool; may ask first' },
  { command: '/slow', usage: '/slow <seconds>', description: 'Streams text for that long' },
  { command: '/fail', usage: '/fail <message>', description: 'Ends the turn with this error' },
  { command: '/remember', usage: '/remember <key>=<value>', description: 'Stores a fact on the machine' },
  { command: '/recall', usage: '/recall <key>', description: 'Reads a stored fact' },
  { command: '/images', usage: '/images', description: 'Lists the images of the message' },
  { command: '/env', usage: '/env <NAME>', description: 'Says whether a secret value is set' },
];

/** The directives that the last line can still become. Empty once an argument is being typed. */
export function matchingDirectives(text: string): readonly Directive[] {
  const line = text.slice(text.lastIndexOf('\n') + 1);
  if (!/^\/[a-z]*$/.test(line)) return [];
  return DIRECTIVES.filter(({ command }) => command.startsWith(line));
}

export const completeDirective = (text: string, { command }: Directive) =>
  `${text.slice(0, text.lastIndexOf('\n') + 1)}${command} `;
