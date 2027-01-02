import { describe, expect, it } from 'vitest';
import {
  AnswerApproval,
  CreateConnector,
  FinishConnectorHarnessSignIn,
  PutConnectorCredential,
  PutConnectorToolRule,
  UpdateConnector,
} from './index.ts';

const http = {
  name: 'x',
  displayName: 'X',
  scope: 'personal',
  transport: 'http',
  url: 'https://mcp.test/mcp',
};
const stdio = { name: 'x', displayName: 'X', scope: 'organization', transport: 'stdio', command: 'node' };
const accepts = (input: object) => CreateConnector.safeParse(input).success;

it('takes a new name for people, and never another one for agents', () => {
  expect(UpdateConnector.parse({ displayName: ' Issue tracker ' })).toEqual({ displayName: 'Issue tracker' });
  expect(UpdateConnector.safeParse({ displayName: '  ' }).success).toBe(false);
  expect(UpdateConnector.safeParse({ displayName: 'x'.repeat(121) }).success).toBe(false);
  expect(UpdateConnector.safeParse({ name: 'tracker' }).success).toBe(false);
});

describe('creating a connector', () => {
  it('uses credentials per user, and leaves the policy to the settings', () => {
    const input = CreateConnector.parse({ ...http, auth: 'none' });
    expect(input.credentialMode).toBe('per_user');
    expect(input.policy).toBeUndefined();
  });

  it.each([
    ['a header name with static_header', { ...http, auth: 'static_header', headerName: 'X-Api-Key' }, true],
    ['no header name', { ...http, auth: 'static_header' }, false],
    ['a header name with bearer_token', { ...http, auth: 'bearer_token', headerName: 'X-Api-Key' }, false],
    ['a protocol header', { ...http, auth: 'static_header', headerName: 'Mcp-Session-Id' }, false],
    ['a password in the URL', { ...http, auth: 'none', url: 'https://u:p@mcp.test' }, false],
    ['no address', { ...http, auth: 'none', url: '' }, false],
    ['what is not an address', { ...http, auth: 'none', url: 'mcp.test/mcp' }, false],
    ['another protocol', { ...http, auth: 'none', url: 'file:///etc/passwd' }, false],
    ['a name with an underscore', { ...http, auth: 'none', name: 'a__b' }, false],
    ['a name that is too long', { ...http, auth: 'none', name: 'a'.repeat(25) }, false],
    ['a shared credential of one person', { ...http, auth: 'bearer_token', credentialMode: 'shared' }, false],
    ['a command', { ...stdio, auth: 'bearer_token', credentialVariable: 'TOKEN' }, true],
    ['a command without its variable', { ...stdio, auth: 'bearer_token' }, false],
    [
      'a variable that changes how it runs',
      { ...stdio, auth: 'none', environment: { LD_PRELOAD: 'x' } },
      false,
    ],
    ['a command of one person', { ...stdio, auth: 'none', scope: 'personal' }, false],
    [
      'a locked allow',
      { ...http, auth: 'none', policy: { defaultEffect: 'allow', allowReadOnly: false, locked: true } },
      false,
    ],
  ])('%s', (_name, input, accepted) => {
    expect(accepts(input)).toBe(accepted);
  });
});

it('never lets an address change', () => {
  expect(UpdateConnector.safeParse({ url: 'https://elsewhere.test' }).success).toBe(false);
});

it('locks only rules of the connector that are not allow', () => {
  const accepted = (input: object) => PutConnectorToolRule.safeParse({ tool: 't', ...input }).success;
  expect(accepted({ level: 'connector', effect: 'deny', locked: true })).toBe(true);
  expect(accepted({ level: 'connector', effect: 'allow', locked: true })).toBe(false);
  expect(accepted({ level: 'connector', effect: null, locked: true })).toBe(false);
  expect(accepted({ level: 'user', effect: 'deny', locked: true })).toBe(false);
  expect(accepted({ level: 'user', effect: null })).toBe(true);
});

it('refuses a credential that could add another header', () => {
  expect(PutConnectorCredential.safeParse({ credential: 'a\r\nX: b' }).success).toBe(false);
});

it('remembers only an answer that allows', () => {
  const accepted = (input: object) => AnswerApproval.safeParse(input).success;
  expect(accepted({ decision: 'allow' })).toBe(true);
  expect(accepted({ decision: 'allow', remember: 'session' })).toBe(true);
  expect(accepted({ decision: 'allow', remember: 'always' })).toBe(true);
  expect(accepted({ decision: 'allow', remember: 'ever' })).toBe(false);
  expect(accepted({ decision: 'deny', remember: 'session' })).toBe(false);
});

it.each([
  ['http://localhost:43127/callback?code=x&state=y', true],
  ['http://127.0.0.1:43127/callback?error=access_denied', true],
  ['https://antigravity.google/oauth-callback?code=x&state=y', true],
  ['a-code/with.signs_~+=', true],
  ['http://localhost:43127/callback', false],
  ['https://example.test/?code=x', false],
  ['https://antigravity.google.example.test/oauth-callback?code=x', false],
  ['two words', false],
  ['', false],
])('takes what a browser shows at the end of a sign-in: %s', (returnAddress, accepted) => {
  expect(FinishConnectorHarnessSignIn.safeParse({ returnAddress }).success).toBe(accepted);
});
