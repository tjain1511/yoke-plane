import {
  type MachineServer,
  type MachineServersView,
  type MachineSignIn,
  PutRepositoryServers,
  RemoveMachineServer,
  type Session,
} from '@yoke/contracts';
import { SESSION_IDS } from './demo-data.ts';

const server = (name: string, digit: string, change: Partial<MachineServer>): MachineServer => ({
  ...{ name, origin: 'user', transport: 'stdio', target: 'node', digest: digit.repeat(64) },
  ...{ state: 'connected', problem: null, tools: 3 },
  ...change,
});
/** What a repository names, and nobody has agreed to. */
const offered = { origin: 'repository', state: 'offered', tools: null } as const;

/** As the harness of one session has them on its machine. */
export const MACHINE_SERVERS: readonly MachineServer[] = [
  server('browser-tests', 'a', { target: 'npx' }),
  server('designs', 'b', {
    ...{ transport: 'http', target: 'https://mcp.designs.example.test/mcp', tools: null },
    state: 'needs_sign_in',
  }),
  server('github', 'c', {
    ...{ transport: 'http', target: 'https://mcp.code.example.test/mcp', tools: null, state: 'shadowed' },
    problem: 'the connector of this session with the same name is used',
  }),
  server('database', 'd', {
    ...offered,
    target: 'DATABASE_URL=${DATABASE_URL} npx -y @example/database-mcp --read-only',
  }),
  server('docs', 'e', { ...offered, transport: 'http', target: 'https://docs.example.test/mcp' }),
];

/** Made by hand in a terminal. */
export const MACHINE_SIGN_INS: readonly MachineSignIn[] = [
  { name: 'sketches', url: 'https://sketches.example.test/mcp', place: 'harness', problem: null },
];

export function createDemoMachineServers() {
  let servers = [...MACHINE_SERVERS];
  const agreed = new Set<string>();

  return (session: Session, method: string, resource: string, body: unknown): Response => {
    if (method === 'GET') {
      const isLive = session.machine?.status === 'running';
      const view: MachineServersView = {
        ...{ supported: true, enabled: true, live: isLive },
        servers:
          session.id === SESSION_IDS.approval
            ? servers.map((one) => (agreed.has(one.digest) ? { ...one, state: 'new' } : one))
            : [],
      };
      return Response.json(view);
    }
    if (resource === 'repository-servers') {
      const { digests, enabled } = PutRepositoryServers.parse(body);
      for (const digest of digests) {
        if (enabled) agreed.add(digest);
        else agreed.delete(digest);
      }
    } else {
      const { name, origin } = RemoveMachineServer.parse(body);
      servers = servers.filter((one) => one.name !== name || one.origin !== origin);
    }
    return new Response(null, { status: 204 });
  };
}
