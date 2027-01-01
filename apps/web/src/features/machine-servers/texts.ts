import type { MachineServer } from '@yoke/contracts';

/** A command of the harness's program for a terminal on the machine. Undefined: there is none to name. */
export function signInCommand(harness: string, name: string): string | undefined {
  if (harness === 'claude-code') return `claude mcp login ${name}`;
  // Without the flag it waits for a browser on the machine.
  return harness === 'codex' ? `codex mcp login ${name} --no-browser` : undefined;
}

const count = (tools: number) => `${String(tools)} ${tools === 1 ? 'tool' : 'tools'}`;
const because = (text: string, problem: string | null) => (problem === null ? text : `${text}: ${problem}`);

export function stateText({ state, problem, tools }: MachineServer): string {
  switch (state) {
    case 'new':
      return 'Used from the next turn on';
    case 'connected':
      return tools === null ? 'Connected' : `Connected, ${count(tools)}`;
    case 'needs_sign_in':
      return 'Needs a sign-in';
    case 'failed':
      return because('Did not connect', problem);
    case 'offered':
      return 'Not enabled';
    case 'shadowed':
      return because('Not used', problem);
    case 'refused':
      return because('Cannot be used', problem);
  }
}

/** Those that somebody can do something about. */
export const hasProblem = ({ state }: Pick<MachineServer, 'state'>): boolean =>
  state === 'needs_sign_in' || state === 'failed';

const names = new Intl.ListFormat('en', { type: 'conjunction' });
const listed = (servers: readonly MachineServer[]) => names.format(servers.map(({ name }) => name));

/** One line of the conversation for each thing there is to say. */
export function newsOf(servers: readonly MachineServer[]): { kind: MachineServer['state']; text: string }[] {
  const of = (state: MachineServer['state']) => servers.filter((server) => server.state === state);
  const offered = of('offered');
  const signIn = of('needs_sign_in');
  return [
    ...(offered.length > 0
      ? [
          {
            kind: 'offered' as const,
            text:
              offered.length === 1
                ? `This repository offers an MCP server: ${listed(offered)}. It is not used.`
                : `This repository offers ${String(offered.length)} MCP servers: ${listed(offered)}. They are not used.`,
          },
        ]
      : []),
    ...(signIn.length > 0
      ? [
          {
            kind: 'needs_sign_in' as const,
            text:
              signIn.length === 1
                ? `The MCP server ${listed(signIn)} on the machine needs a sign-in.`
                : `The MCP servers ${listed(signIn)} on the machine need a sign-in.`,
          },
        ]
      : []),
    ...[...of('shadowed'), ...of('refused'), ...of('failed')].map((server) => ({
      kind: server.state,
      text: `The MCP server ${server.name} on the machine ${
        server.state === 'failed' ? 'did not connect' : 'is not used'
      }${server.problem === null ? '' : `: ${server.problem}`}.`,
    })),
  ];
}
