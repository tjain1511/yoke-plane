import { describe, expect, it } from 'vitest';
import { bindingConflict, type BindingRule, effectiveSecrets, privateNetworks } from './secret-bindings.ts';

const rule = (id: string, extra: Partial<BindingRule> = {}): BindingRule => ({
  id,
  sourceId: `source-${id}`,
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
