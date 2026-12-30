import type { ConnectorPolicy, ToolEffect } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  connectorOfTool,
  decideTool,
  exposedToolName,
  MAX_EXPOSED_TOOL_NAME,
  toolChanges,
} from './connectors.ts';

const policy = (extra: Partial<ConnectorPolicy> = {}): ConnectorPolicy => ({
  defaultEffect: 'ask',
  allowReadOnly: false,
  locked: false,
  ...extra,
});
const rule = (effect: ToolEffect, locked = false) => ({ effect, locked });

describe('tool policy', () => {
  it.each([
    ['the default', policy(), false, undefined, undefined, 'ask', 'default', false],
    ['read-only without opting in', policy(), true, undefined, undefined, 'ask', 'default', false],
    ['read-only', policy({ allowReadOnly: true }), true, undefined, undefined, 'allow', 'read_only', false],
    ['not read-only', policy({ allowReadOnly: true }), false, undefined, undefined, 'ask', 'default', false],
    ['a rule', policy(), false, rule('allow'), undefined, 'allow', 'connector', false],
    [
      'a rule on a read-only tool',
      policy({ allowReadOnly: true }),
      true,
      rule('deny'),
      undefined,
      'deny',
      'connector',
      false,
    ],
    ['a user who loosens', policy(), false, rule('deny'), 'allow', 'allow', 'user', false],
    ['a user who tightens', policy(), false, rule('allow'), 'deny', 'deny', 'user', false],
    ['a user who repeats it', policy(), false, rule('ask'), 'ask', 'ask', 'connector', false],
    ['loosening a locked deny', policy(), false, rule('deny', true), 'allow', 'deny', 'connector', true],
    ['loosening a locked ask', policy(), false, rule('ask', true), 'allow', 'ask', 'connector', true],
    ['tightening a locked ask', policy(), false, rule('ask', true), 'deny', 'deny', 'user', true],
    [
      'loosening a locked default',
      policy({ locked: true }),
      false,
      undefined,
      'allow',
      'ask',
      'default',
      true,
    ],
    [
      'loosening a rule under a locked default',
      policy({ locked: true }),
      false,
      rule('deny'),
      'allow',
      'deny',
      'connector',
      true,
    ],
  ] as const)(
    '%s',
    (_name, connectorPolicy, readOnly, connectorRule, userRule, effect, decidedBy, locked) => {
      expect(decideTool({ policy: connectorPolicy, readOnly, connectorRule, userRule })).toEqual({
        effect,
        decidedBy,
        locked,
      });
    },
  );
});

describe('exposed tool names', () => {
  it('keep a short plain name', () => {
    expect(exposedToolName('git-hub', 'create_issue')).toBe('git-hub__create_issue');
    expect(connectorOfTool('git-hub__create__issue')).toBe('git-hub');
    expect(connectorOfTool('create_issue')).toBeNull();
    expect(connectorOfTool('__x')).toBeNull();
  });

  it('are cut to a safe length and stay distinct and stable', () => {
    const connector = 'c'.repeat(24);
    const long = 'a'.repeat(100);
    const names = ['b', 'c'].map((end) => exposedToolName(connector, long + end));
    for (const name of names) {
      expect(name).toHaveLength(MAX_EXPOSED_TOOL_NAME);
      expect(name).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(connectorOfTool(name)).toBe(connector);
    }
    expect(names[0]).not.toBe(names[1]);
    expect(exposedToolName(connector, `${long}b`)).toBe(names[0]);
  });

  it('replace characters that models do not accept', () => {
    expect(exposedToolName('x', 'a.b')).toMatch(/^x__a_b_[0-9a-f]{8}$/);
    expect(exposedToolName('x', 'a.b')).not.toBe(exposedToolName('x', 'a/b'));
  });
});

it('tells what changed between two tool lists', () => {
  const before = new Map(Object.entries({ kept: '1', edited: '1', gone: '1' }));
  const after = new Map(Object.entries({ kept: '1', edited: '2', fresh: '1' }));
  expect(toolChanges(before, after)).toEqual({ added: ['fresh'], removed: ['gone'], changed: ['edited'] });
});
