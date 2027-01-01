import { describe, expect, it } from 'vitest';
import {
  bindingConflict,
  type BindingRule,
  connectionProblem,
  effectiveSecrets,
  mayLeaveOut,
  privateNetworks,
  sessionsNeed,
} from './secret-bindings.ts';
import { resolveSettings } from './settings.ts';

const rule = (id: string, extra: Partial<BindingRule> = {}): BindingRule => ({
  id,
  sourceId: `source-${id}`,
  ownerUserId: null,
  projectId: null,
  mode: 'always',
  delivery: { type: 'environment', variables: { TOKEN: 'value' } },
  ...extra,
});
const aws = { delivery: { type: 'aws_container' } } as const;

describe('secret bindings', () => {
  it('let the session decide before its project, and the project before the organization', () => {
    const organization = rule('a', {
      delivery: { type: 'environment', variables: { TOKEN: 'value', ONLY_HERE: 'other' } },
    });
    const project = rule('b', { projectId: 'p' });
    const chosen = rule('c', { mode: 'optional' });
    const from = (bindings: BindingRule[]) => effectiveSecrets(bindings).environment.get('TOKEN')?.sourceId;
    expect(from([project, organization])).toBe('source-b');
    expect(from([chosen, project, organization])).toBe('source-c');
    expect(from([organization])).toBe('source-a');
    expect([...effectiveSecrets([chosen, project, organization]).environment.keys()].sort()).toEqual([
      'ONLY_HERE',
      'TOKEN',
    ]);
  });

  it('of members only fill what administrators left open', () => {
    const own = rule('c', { ownerUserId: 'u', mode: 'optional' });
    const ownProject = rule('d', { ownerUserId: 'u', projectId: 'p' });
    const from = (bindings: BindingRule[]) => effectiveSecrets(bindings).environment.get('TOKEN')?.sourceId;
    expect(from([own, ownProject, rule('a')])).toBe('source-a');
    expect(from([ownProject, own])).toBe('source-c');
    expect(from([rule('e', { ownerUserId: 'u' }), ownProject])).toBe('source-d');
    expect(bindingConflict(rule('a'), rule('b', { ownerUserId: 'u' }))).toBeNull();
    expect(bindingConflict(rule('a', { ownerUserId: 'v' }), rule('b', { ownerUserId: 'u' }))).toBeNull();
    expect(bindingConflict(rule('a', { ownerUserId: 'u' }), rule('b', { ownerUserId: 'u' }))).toBe('TOKEN');
  });

  it('keep the keys for AWS SDKs apart from the variables', () => {
    const { environment, awsSourceId } = effectiveSecrets([
      rule('a', aws),
      rule('b', { projectId: 'p', ...aws }),
    ]);
    expect([environment.size, awsSourceId]).toEqual([0, 'source-b']);
  });

  it('join every private network once, and need it when one of them does', () => {
    const joins = (required: boolean) => ({ delivery: { type: 'private_network', required } }) as const;
    const bindings = [
      rule('a', joins(false)),
      rule('b', { sourceId: 'source-a', projectId: 'p', ...joins(true) }),
      rule('c', { mode: 'optional', ...joins(false) }),
      rule('d'),
    ];
    expect([...privateNetworks(bindings)]).toEqual([
      ['source-a', { required: true }],
      ['source-c', { required: false }],
    ]);
    expect(effectiveSecrets(bindings).environment.size).toBe(1);
    expect(bindingConflict(rule('a', joins(true)), rule('c', joins(true)))).toBeNull();
  });

  it('conflict only when nothing says which one counts', () => {
    expect(bindingConflict(rule('a'), rule('b'))).toBe('TOKEN');
    expect(bindingConflict(rule('a'), rule('b', { projectId: 'p' }))).toBeNull();
    expect(bindingConflict(rule('a', { projectId: 'p' }), rule('b', { projectId: 'q' }))).toBeNull();
    const chosen = { mode: 'optional' } as const;
    expect(bindingConflict(rule('a', chosen), rule('b', { ...chosen, projectId: 'p' }))).toBe('TOKEN');
    expect(bindingConflict(rule('a', aws), rule('b'))).toBeNull();
    expect(bindingConflict(rule('a', aws), rule('b', aws))).toBe('the keys for AWS SDKs');
    const other = { type: 'environment', variables: { toString: 'x' } } as const;
    expect(bindingConflict(rule('a', { delivery: other }), rule('b'))).toBeNull();
  });
});

it('a connection says why it gives nothing', () => {
  const settings = (value: boolean) => {
    const defaults = resolveSettings([]);
    return {
      ...defaults,
      'connections.allowPersonal': { ...defaults['connections.allowPersonal'], value },
    };
  };
  const personal = { kind: 'static', disabled: false, personal: true } as const;
  expect(connectionProblem(personal, settings(true))).toBeNull();
  expect(connectionProblem(personal, settings(false))).toEqual({
    code: 'not_allowed',
    reason: expect.stringMatching(/do not allow personal/) as string,
  });
  expect(connectionProblem({ ...personal, personal: false }, settings(false))).toBeNull();
  expect(connectionProblem({ ...personal, disabled: true }, settings(true))).toEqual({
    code: 'disabled',
    reason: 'it is disabled',
  });
});

describe('a connection that does not work', () => {
  const policy = (value: 'as_set' | 'continue' | 'refuse') => {
    const key = 'connections.whenUnavailable';
    return { [key]: { ...resolveSettings([])[key], value } };
  };
  const network = (required: boolean) => ({ type: 'private_network', required }) as const;

  it('stops no turn unless somebody said that sessions need it', () => {
    expect(resolveSettings([])['connections.whenUnavailable'].value).toBe('as_set');
    expect(sessionsNeed({ required: false }, policy('as_set'))).toBe(false);
    expect(sessionsNeed({ required: true }, policy('as_set'))).toBe(true);
    expect(sessionsNeed({ required: false, delivery: network(true) }, policy('as_set'))).toBe(true);
    expect(sessionsNeed({ required: false, delivery: network(false) }, policy('as_set'))).toBe(false);
  });

  it('is decided for all connections where the settings say so', () => {
    expect(sessionsNeed({ required: true, delivery: network(true) }, policy('continue'))).toBe(false);
    expect(sessionsNeed({ required: false }, policy('refuse'))).toBe(true);
  });

  it('can be left out by a session unless administrators made it one that sessions need', () => {
    expect(mayLeaveOut(rule('a'), false)).toBe(true);
    expect(mayLeaveOut(rule('a'), true)).toBe(false);
    expect(mayLeaveOut(rule('a', { delivery: network(true) }), false)).toBe(false);
    expect(mayLeaveOut(rule('a', { ownerUserId: 'u' }), true)).toBe(true);
    // Not chosen is enough for those.
    expect(mayLeaveOut(rule('a', { mode: 'optional' }), false)).toBe(false);
  });
});
