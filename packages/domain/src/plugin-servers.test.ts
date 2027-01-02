import { describe, expect, it } from 'vitest';
import {
  authForServer,
  connectorsForPlugins,
  deniesEverything,
  heirOf,
  isSameAddress,
  leftOut,
  missingVariables,
  type NeedingPlugin,
  requiredBy,
  type ServerCandidate,
} from './plugin-servers.ts';

const FAR = 'https://mcp.example.test/mcp';
const plugin = (id: string, change: Partial<NeedingPlugin> = {}, url = FAR): NeedingPlugin => ({
  ...{ id, name: id, ownerUserId: null, projectId: null },
  contents: { remoteServers: [{ name: 'far', url }] },
  ...change,
});
const connector = (id: string, change: Partial<ServerCandidate> = {}): ServerCandidate => ({
  ...{ id, name: id, ownerUserId: null, url: FAR, harnesses: null, disabledAt: null },
  ...{ plugin: null, pluginProjectId: null },
  ...change,
});
const of = (id: string, projectId: string | null = null) => ({
  plugin: { id, name: id, server: 'far' },
  pluginProjectId: projectId,
});
const catalogue = { chosen: [], harness: null, allowPersonal: true };
const used = (
  plugins: NeedingPlugin[],
  candidates: ServerCandidate[],
  change: Partial<Parameters<typeof connectorsForPlugins>[2]> = {},
) =>
  connectorsForPlugins(plugins, candidates, { ...catalogue, ...change }).map(
    ({ connector: one, problem }) => one?.id ?? problem,
  );

describe('the connector for a server of a plugin', () => {
  it('is the chosen one, its own, one of the organization, or a personal one, in this order', () => {
    const mine = plugin('p', { ownerUserId: 'ada' });
    const all = [
      connector('personal', { ownerUserId: 'ada' }),
      connector('shared'),
      connector('own', { ownerUserId: 'ada', ...of('p') }),
      connector('chosen', { ownerUserId: 'ada' }),
    ];
    const chosen = [{ id: 'chosen', name: 'chosen' }];
    expect(used([mine], all, { chosen })).toEqual(['chosen']);
    expect(used([mine], all)).toEqual(['own']);
    expect(used([mine], all.slice(0, 2))).toEqual(['shared']);
    expect(used([mine], all.slice(0, 1))).toEqual(['personal']);
    expect(used([mine], all.slice(0, 1), { allowPersonal: false })).toEqual(['missing']);
    expect(used([mine], [])).toEqual(['missing']);
  });

  it('has the same address, and works in the harness of the session', () => {
    expect(isSameAddress('HTTPS://MCP.example.test:443/mcp', FAR)).toBe(true);
    expect(isSameAddress(`${FAR}/`, FAR)).toBe(false);
    expect(used([plugin('p')], [connector('other', { url: 'https://other.example.test/' })])).toEqual([
      'missing',
    ]);
    const ofHarness = [connector('c', { harnesses: ['codex'] })];
    expect(used([plugin('p')], ofHarness)).toEqual(['missing']);
    expect(used([plugin('p')], ofHarness, { harness: 'codex' })).toEqual(['c']);
    expect(used([plugin('p')], ofHarness, { harness: 'claude-code' })).toEqual(['missing']);
    const placeholder = plugin('p', {}, 'https://mcp.example.test/${TEAM}');
    expect(used([placeholder], [])).toEqual(['unsupported']);
  });

  it('is never one that the people of the plugin could not have', () => {
    const theirs = connector('theirs', { ownerUserId: 'grace' });
    expect(used([plugin('p')], [theirs])).toEqual(['missing']);
    expect(used([plugin('p', { ownerUserId: 'ada' })], [theirs])).toEqual(['missing']);
    // One of a plugin of a project may share a credential that only the project is meant to use.
    const ofProject = connector('of-project', of('q', 'web'));
    expect(used([plugin('p', { ownerUserId: 'ada' })], [ofProject])).toEqual(['missing']);
    expect(used([plugin('p')], [ofProject])).toEqual(['missing']);
    expect(used([plugin('p', { projectId: 'api' })], [ofProject])).toEqual(['missing']);
    expect(used([plugin('p', { projectId: 'web' })], [ofProject])).toEqual(['of-project']);
    const ofAll = connector('of-all', of('q'));
    expect(used([plugin('p', { ownerUserId: 'ada' })], [ofAll])).toEqual(['of-all']);
  });

  it('gives way to a chosen one with the same name, and takes another one where there is one', () => {
    const chosen = [{ id: 'elsewhere', name: 'board' }];
    const board = connector('a', { name: 'board' });
    expect(used([plugin('p')], [board], { chosen })).toEqual(['name_taken']);
    expect(used([plugin('p')], [board, connector('b')], { chosen })).toEqual(['b']);
    const two = [
      plugin('p'),
      plugin('q', { contents: { remoteServers: [{ name: 'x', url: 'https://x.example.test/' }] } }),
    ];
    const clash = [board, connector('c', { name: 'board', url: 'https://x.example.test/' })];
    expect(used(two, clash)).toEqual(['a', 'name_taken']);
  });

  it('is an enabled one where there is a choice', () => {
    const disabled = connector('a', { disabledAt: new Date() });
    expect(used([plugin('p')], [disabled])).toEqual(['a']);
    expect(used([plugin('p')], [disabled, connector('b')])).toEqual(['b']);
  });
});

describe('a connector that plugins need', () => {
  it('is needed until the last of them is gone', () => {
    const count = (...plugins: NeedingPlugin[]) =>
      requiredBy(connectorsForPlugins(plugins, [connector('c')], catalogue)).get('c');
    expect(count(plugin('p'), plugin('q'))).toEqual([
      { id: 'p', name: 'p', server: 'far' },
      { id: 'q', name: 'q', server: 'far' },
    ]);
    expect(count(plugin('q'))).toHaveLength(1);
    expect(count()).toBeUndefined();
  });

  it('cannot be left out, and others can', () => {
    const needed = { id: 'c', requiredBy: [{ id: 'p', name: 'p', server: 'far' }] };
    const free = { id: 'd', requiredBy: [] };
    expect(leftOut([free, needed], ['d'])).toBe(needed);
    expect(leftOut([free, needed], ['c'])).toBeUndefined();
  });

  it('cannot be denied as a whole, which a default of "deny" with readable tools is not', () => {
    expect(deniesEverything({ defaultEffect: 'deny', allowReadOnly: false })).toBe(true);
    expect(deniesEverything({ defaultEffect: 'deny', allowReadOnly: true })).toBe(false);
    expect(deniesEverything({ defaultEffect: 'ask', allowReadOnly: false })).toBe(false);
  });
});

describe('a connector that its plugin gives up', () => {
  const given = (change: Partial<ServerCandidate> = {}) =>
    connector('c', { plugin: { id: 'p', name: 'p', server: 'far' }, ...change });

  it('goes to another plugin of the same owner that has nothing else for the address', () => {
    expect(heirOf('c', [plugin('q')], [given()])).toEqual({ id: 'q', name: 'q', server: 'far' });
    expect(heirOf('c', [], [given()])).toBeUndefined();
    expect(heirOf('c', [plugin('q')], [given(), connector('d')])).toBeUndefined();
    expect(heirOf('c', [plugin('q')], [])).toBeUndefined();
  });

  it('leaves neither its owner nor its project', () => {
    expect(heirOf('c', [plugin('q')], [given({ ownerUserId: 'someone' })])).toBeUndefined();
    expect(heirOf('c', [plugin('q')], [given({ pluginProjectId: 'project' })])).toBeUndefined();
  });
});

it('signs in as the headers of the plugin and the address say', () => {
  const auth = (headers: string[] | undefined, kind: Parameters<typeof authForServer>[1] = 'sign_in') =>
    authForServer({ name: 'far', url: FAR, ...(headers && { headers }) }, kind);
  expect(auth([], 'open')).toEqual({ auth: 'none', headerName: null });
  expect(auth([])).toEqual({ auth: 'oauth', headerName: null });
  expect(auth(undefined, 'unreachable')).toEqual({ auth: 'oauth', headerName: null });
  expect(auth(['X-Team', 'authorization'])).toEqual({ auth: 'bearer_token', headerName: null });
  expect(auth(['X-Key'], 'open')).toEqual({ auth: 'static_header', headerName: 'X-Key' });
});

it('names the variables that nobody gives a program', () => {
  expect(missingVariables({ needs: ['A', 'B'] }, new Set(['A']))).toEqual(['B']);
});
