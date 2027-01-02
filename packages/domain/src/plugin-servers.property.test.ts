import { HarnessKind } from '@yoke/contracts';
import { fc } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import {
  connectorsForPlugins,
  heirOf,
  leftOut,
  type NeedingPlugin,
  requiredBy,
  type ServerCandidate,
} from './plugin-servers.ts';

/** Few of everything, so that addresses, names, people and projects meet. */
const URLS = ['https://a.example.test/mcp', 'https://b.example.test/mcp', 'https://A.example.test:443/mcp'];
const url = fc.constantFrom(...URLS);
const name = fc.constantFrom('board', 'docs', 'mail');
const person = fc.constantFrom(null, 'ada', 'grace');
const project = fc.constantFrom(null, 'web', 'api');

/** A personal plugin is of no project. */
const owner = fc
  .record({ ownerUserId: person, projectId: project })
  .map((one) => (one.ownerUserId === null ? one : { ...one, projectId: null }));
const plugins: fc.Arbitrary<NeedingPlugin[]> = fc.uniqueArray(
  fc
    .tuple(
      fc.constantFrom('p', 'q', 'r', 's'),
      owner,
      fc.uniqueArray(fc.record({ name, url }), { maxLength: 3, selector: (one) => one.name }),
    )
    .map(([id, whose, remoteServers]) => ({ id, name: id, ...whose, contents: { remoteServers } })),
  { maxLength: 4, selector: ({ id }) => id },
);
/** Two of one owner never have the same name. */
const connectors: fc.Arbitrary<ServerCandidate[]> = fc
  .uniqueArray(
    fc
      .record({
        ...{ id: fc.uuid(), name, url, ownerUserId: person },
        harnesses: fc.option(fc.subarray([...HarnessKind.options])),
        disabledAt: fc.constantFrom(null, new Date(0)),
        made: fc.option(fc.record({ id: fc.constantFrom('p', 'q', 'gone'), server: name, project })),
      })
      .map(({ made, ...rest }) => ({
        ...rest,
        plugin: made ? { id: made.id, name: made.id, server: made.server } : null,
        pluginProjectId: made?.project ?? null,
      })),
    { maxLength: 8, selector: (one) => `${one.ownerUserId ?? ''} ${one.name}` },
  )
  .filter((all) => new Set(all.map(({ id }) => id)).size === all.length);
/** People cannot choose two of the same name for a session. */
const session = fc
  .record({ plugins, connectors, picks: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }) })
  .chain(({ picks, ...rest }) => {
    const picked = rest.connectors.filter((_, index) => picks[index]);
    const chosen = picked.filter(
      (one, index) => picked.findIndex((other) => other.name === one.name) === index,
    );
    return fc.record({
      ...{ plugins: fc.constant(rest.plugins), connectors: fc.constant(rest.connectors) },
      how: fc.record({
        chosen: fc.constant(chosen),
        harness: fc.option(fc.constantFrom(...HarnessKind.options)),
        allowPersonal: fc.boolean(),
      }),
    });
  });

describe('the connectors that plugins bring to a session', () => {
  it('never take the name of one that somebody chose, or of each other', () => {
    fc.assert(
      fc.property(session, ({ plugins, connectors, how }) => {
        const needs = connectorsForPlugins(plugins, connectors, how);
        const all = new Map(
          [...how.chosen, ...needs.flatMap(({ connector }) => connector ?? [])].map((c) => [c.id, c]),
        );
        const names = [...all.values()].map((one) => one.name);
        expect(new Set(names).size).toBe(names.length);
      }),
    );
  });

  it('are never what only somebody else has, or what another project has', () => {
    fc.assert(
      fc.property(session, ({ plugins, connectors, how }) => {
        for (const { plugin, connector } of connectorsForPlugins(plugins, connectors, how)) {
          if (!connector || connector.plugin?.id === plugin.id) continue;
          if (how.chosen.some(({ id }) => id === connector.id)) continue;
          if (connector.ownerUserId !== null) {
            expect(connector.ownerUserId).toBe(plugin.ownerUserId);
            expect(how.allowPersonal).toBe(true);
          }
          if (connector.pluginProjectId !== null) expect(connector.pluginProjectId).toBe(plugin.projectId);
        }
      }),
    );
  });

  it('are the same in whatever order the connectors are read', () => {
    fc.assert(
      fc.property(
        session.chain((one) => {
          const all = { minLength: one.connectors.length };
          return fc.tuple(fc.constant(one), fc.shuffledSubarray(one.connectors, all));
        }),
        ([{ plugins, connectors, how }, shuffled]) => {
          const needs = connectorsForPlugins(plugins, connectors, how);
          expect(connectorsForPlugins(plugins, shuffled, how)).toEqual(needs);
        },
      ),
    );
  });

  it('are needed exactly as long as a plugin uses them, and until then nobody can leave them out', () => {
    fc.assert(
      fc.property(session, ({ plugins, connectors, how }) => {
        const needs = connectorsForPlugins(plugins, connectors, how);
        const by = requiredBy(needs);
        const uses = needs.filter(({ connector }) => connector !== null);
        expect([...by.values()].flat()).toHaveLength(uses.length);
        for (const { plugin, server, connector } of uses) {
          expect(by.get(connector?.id ?? '')).toContainEqual({
            id: plugin.id,
            name: plugin.name,
            server: server.name,
          });
        }
        const held = connectors.map(({ id }) => ({ id, requiredBy: by.get(id) ?? [] }));
        const wanted = held.filter((one) => one.requiredBy.length === 0).map(({ id }) => id);
        expect(leftOut(held, [...by.keys()])).toBeUndefined();
        if (by.size > 0) expect(by.has(leftOut(held, wanted)?.id ?? '')).toBe(true);
      }),
    );
  });
});

it('a connector that its plugin gives up goes only to one of the same owner and project that misses it', () => {
  fc.assert(
    fc.property(plugins, connectors, fc.nat(), (plugins, connectors, at) => {
      const connector = connectors[at % Math.max(1, connectors.length)];
      fc.pre(connector !== undefined);
      const heir = heirOf(connector.id, plugins, connectors);
      if (!heir) return;
      const plugin = plugins.find(({ id }) => id === heir.id);
      expect(plugin?.ownerUserId).toBe(connector.ownerUserId);
      if (connector.pluginProjectId !== null) expect(plugin?.projectId).toBe(connector.pluginProjectId);
      const others = connectors.filter((one) => one !== connector);
      const catalogue = { chosen: [], harness: null, allowPersonal: true };
      const need = (among: ServerCandidate[]) =>
        connectorsForPlugins(plugin ? [plugin] : [], among, catalogue).find(
          ({ server }) => server.name === heir.server,
        );
      expect(need(others)?.problem).toBe('missing');
      // Once it is theirs, they have it in every harness, or hear that two of theirs have one name.
      const given = {
        ...connector,
        plugin: heir,
        pluginProjectId: plugin?.projectId ?? null,
        harnesses: null,
      };
      const now = need([...others, given]);
      expect(now?.problem === 'name_taken' || now?.connector?.id === connector.id).toBe(true);
    }),
  );
});
