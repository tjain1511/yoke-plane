import { describe, expect, it } from 'vitest';
import { secretSources, SOURCE_IDS } from '../../demo/demo-secrets.ts';
import { checkBinding, newBinding, rowOf } from './binding-values.ts';

const find = (id: string) => secretSources(0).find((source) => source.id === id);
const environment = (variables: [string, string][]) => ({
  ...newBinding(find(SOURCE_IDS.database)),
  rows: variables.map(([variable, field], id) => ({ id, variable, field })),
});

describe('what sessions get', () => {
  it('begins with what is usual for the kind, in the project of the source', () => {
    const reports = find(SOURCE_IDS.reports);
    expect(checkBinding(newBinding(reports))).toEqual({
      ok: true,
      input: {
        sourceId: SOURCE_IDS.reports,
        projectId: reports?.projectId,
        mode: 'always',
        delivery: {
          type: 'environment',
          variables: {
            AWS_ACCESS_KEY_ID: 'AWS_ACCESS_KEY_ID',
            AWS_SECRET_ACCESS_KEY: 'AWS_SECRET_ACCESS_KEY',
            AWS_SESSION_TOKEN: 'AWS_SESSION_TOKEN',
          },
        },
      },
    });
  });

  it('names no variables when AWS programs fetch the keys', () => {
    const values = { ...newBinding(find(SOURCE_IDS.reports)), delivery: 'aws_container' as const, rows: [] };
    expect(checkBinding(values)).toMatchObject({ ok: true, input: { delivery: { type: 'aws_container' } } });
  });

  it('says at the row what is wrong with it', () => {
    const values = environment([
      ['', 'a'],
      ['PATH', 'a'],
      ['1ST', 'a'],
      ['USER_NAME', ''],
      ['TWICE', 'a'],
      ['TWICE', 'b'],
    ]);
    expect(checkBinding(values)).toEqual({
      ok: false,
      problems: {
        rows: {
          0: { variable: 'Enter the name of a variable.' },
          1: { variable: 'The platform or the harness uses this variable itself.' },
          2: { variable: 'Must be the name of an environment variable.' },
          3: { field: 'Enter the field of the secret.' },
          5: { variable: 'This variable is in the list twice.' },
        },
      },
    });
    expect(checkBinding(newBinding(undefined))).toMatchObject({ problems: { sourceId: 'Choose a source.' } });
  });

  it('finds the row that a conflict is about, and not one with a similar name', () => {
    const { rows } = environment([
      ['PG', 'a'],
      ['PGUSER', 'b'],
    ]);
    expect(rowOf(rows, 'the secret source "A" already sets PGUSER here')?.id).toBe(1);
    expect(rowOf(rows, 'something else')).toBeUndefined();
  });
});
