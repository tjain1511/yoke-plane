import { COMPACT_COMMAND, type CompactionSupport, type PluginContents } from '@yoke/contracts';

/** Something that a message can begin with. */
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

/** Of the product itself, with every harness. The agent never sees it. */
export const CLEAR: Directive = {
  command: '/clear',
  usage: '/clear',
  description: 'The agent forgets the conversation. Files and messages stay',
};

/** What the harness does itself with the conversation, when it can. Undefined: it cannot on request. */
export const compactDirective = ({ manual, instructions }: CompactionSupport): Directive | undefined =>
  manual
    ? {
        command: COMPACT_COMMAND,
        usage: instructions ? `${COMPACT_COMMAND} [what to keep]` : COMPACT_COMMAND,
        description: 'The agent goes on with a summary of the conversation. Files and messages stay',
      }
    : undefined;

interface WithCommands {
  name: string;
  status: 'active' | 'disabled';
  contents: Pick<PluginContents, 'commands' | 'skills'>;
}

/** The commands of plugins, and their skills, which can be asked for in the same way. */
export const commandsOf = (plugins: readonly WithCommands[]): Directive[] =>
  plugins
    .filter(({ status }) => status === 'active')
    .flatMap(({ name, contents: { commands, skills } }) => [
      ...commands.map((command) => ({
        command: `/${name}:${command.name}`,
        usage: `/${name}:${command.name} ${command.argumentHint}`.trim(),
        description: command.description,
      })),
      ...skills
        .filter((skill) => !commands.some((command) => command.name === skill.name))
        .map((skill) => ({
          command: `/${name}:${skill.name}`,
          usage: `/${name}:${skill.name}`,
          description: skill.description,
        })),
    ]);

/**
 * Those that the message can still become. A command is the whole message, so only its beginning counts. The
 * name of the plugin can be left out while searching.
 */
export function matchingCommands(text: string, commands: readonly Directive[]): Directive[] {
  const [, typed] = /^\/([\w:.-]*)$/.exec(text) ?? [];
  if (typed === undefined) return [];
  const query = typed.toLowerCase();
  const rank = ({ command }: Directive) => {
    const name = command.slice(1).toLowerCase();
    if (name.startsWith(query) || name.slice(name.indexOf(':') + 1).startsWith(query)) return 0;
    return name.includes(query) ? 1 : 2;
  };
  const ranked = commands.map((command) => ({ command, rank: rank(command) }));
  return ranked
    .filter((one) => one.rank < 2)
    .sort((a, b) => a.rank - b.rank)
    .map(({ command }) => command);
}

export const completeDirective = (text: string, { command }: Directive) =>
  `${text.slice(0, text.lastIndexOf('\n') + 1)}${command} `;
