import type { MachineServer, ServerUse } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { asLastSeen, type FoundServer, plainAddress, plainProblem, planServers } from './machine-servers.ts';

const USE: ServerUse = { taken: [], repository: [] };
const found = (
  name: string,
  origin: FoundServer['origin'] = 'user',
  definition: unknown = { command: 'x' },
) => ({
  ...{ name, origin, definition },
});
const states = (servers: readonly MachineServer[]) =>
  servers.map(({ name, origin, state }) => `${origin} ${name}: ${state}`);

it('lets the platform win over people, and people over repositories', () => {
  const { servers, used } = planServers(
    [
      ...[found('same', 'repository'), found('same', 'user'), found('same', 'local')],
      ...[found('Designs'), found('plugin_demo_srv'), found('free')],
    ],
    { taken: ['designs'], repository: 'all' },
    ['plugin_demo_srv'],
  );
  expect(states(servers)).toEqual([
    'local same: new',
    'user same: shadowed',
    'user Designs: shadowed',
    'user plugin_demo_srv: shadowed',
    'user free: new',
    'repository same: shadowed',
  ]);
  expect(used.map(({ name }) => name)).toEqual(['same', 'free']);
});

it.each(['yoke', 'YOKE', 'claude-code', 'yoke__x', 'yoke_', 'a__b', 'a b', 'a.b', '', 'x'.repeat(65)])(
  'refuses the name %j, which could pass for something else',
  (name) => {
    expect(planServers([found(name)], USE, [])).toMatchObject({ servers: [{ state: 'refused' }], used: [] });
  },
);

it('refuses what it does not understand', () => {
  for (const definition of [null, 'x', {}, { type: 'sdk', name: 'x' }, { type: 'http' }, { command: 1 }]) {
    expect(states(planServers([found('a', 'user', definition)], USE, []).servers)).toEqual([
      'user a: refused',
    ]);
  }
  const helper = { type: 'http', url: 'http://a.test', headersHelper: './run' };
  expect(planServers([found('a', 'user', helper)], USE, []).used).toEqual([]);
});

it('uses a server of a repository only as it was when somebody agreed', () => {
  const definition = { command: 'npx', args: ['a b', '-y'], env: { TOKEN: '${TOKEN}' } };
  const offer = planServers([found('theirs', 'repository', definition)], USE, []);
  expect(offer).toMatchObject({
    servers: [{ state: 'offered', target: 'TOKEN=${TOKEN} npx "a b" -y' }],
    used: [],
  });
  const repository = [offer.servers[0]?.digest ?? ''];
  const reordered = { env: definition.env, args: definition.args, command: 'npx' };
  const agreed = (change: object) =>
    planServers([found('theirs', 'repository', { ...reordered, ...change })], { taken: [], repository }, [])
      .used;
  expect(agreed({})).toHaveLength(1);
  expect(agreed({ args: ['other'] })).toEqual([]);
  // Also what nobody was shown.
  expect(agreed({ unknown: true })).toEqual([]);
  expect(planServers([found('theirs', 'repository')], { taken: [], repository: null }, []).servers).toEqual(
    [],
  );
  const long = found('theirs', 'repository', { command: 'x'.repeat(2_001) });
  expect(planServers([long], { taken: [], repository: 'all' }, []).servers).toMatchObject([
    { state: 'refused' },
  ]);
});

it('keeps what may be secret out of what people see', () => {
  const secret = { type: 'http', url: 'https://ada:SECRET@a.test/mcp/?key=SECRET', headers: { a: 'SECRET' } };
  const stdio = { command: '/opt/tool', args: ['--key=SECRET'], env: { KEY: 'SECRET' } };
  const { servers } = planServers([found('a', 'user', secret), found('b', 'local', stdio)], USE, []);
  expect(servers.map(({ target }) => target)).toEqual(['tool', 'https://a.test/mcp/']);
  expect(JSON.stringify(servers)).not.toContain('SECRET');
  expect(plainAddress('not an address?SECRET')).toBe('an address');
  expect(plainProblem('HTTP 500 from https://u:SECRET@a.test/x?k=SECRET.')).toBe(
    'HTTP 500 from https://a.test/x',
  );
});

it('remembers what the last turn saw of a server that is still the same', () => {
  const [now] = planServers([found('a')], USE, []).servers;
  if (!now) throw new Error('no server');
  const seen: MachineServer = { ...now, state: 'connected', tools: 3 };
  expect(asLastSeen([now], [seen])).toEqual([seen]);
  expect(asLastSeen([now], [{ ...seen, digest: '0'.repeat(64) }])).toEqual([now]);
  expect(asLastSeen([{ ...now, state: 'shadowed' }], [seen])).toMatchObject([{ state: 'shadowed' }]);
});
