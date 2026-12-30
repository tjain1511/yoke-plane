import { testKey } from '@yoke/secrets/testing';
import { expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const base = {
  DATABASE_URL: 'postgres://u:p@db/yoke',
  YOKE_PUBLIC_URL: 'https://yoke.test',
  YOKE_SESSION_SECRET: 'synthetic-session-secret-for-tests-only',
  YOKE_GATEWAY_URL: 'https://gateway.test',
  OIDC_ISSUER: 'https://idp.test',
  OIDC_CLIENT_ID: 'yoke',
  OIDC_CLIENT_SECRET: 'synthetic',
  YOKE_SECRETS_KEK: testKey('k1'),
};
const rules = '[{"server":"*","tool":"*","effect":"allow"}]';

it('applies the documented defaults and is not in development unless told', () => {
  expect(loadConfig(base)).toMatchObject({
    YOKE_ENV: 'production',
    YOKE_IDLE_TIMEOUT_SECONDS: 900,
    YOKE_MAX_LIFETIME_SECONDS: 604_800,
    YOKE_RESTORE_BUDGET_CHARS: 100_000,
  });
});

it('takes the restore budget only within the limits of its setting', () => {
  expect(loadConfig({ ...base, YOKE_RESTORE_BUDGET_CHARS: '5000' }).YOKE_RESTORE_BUDGET_CHARS).toBe(5_000);
  expect(() => loadConfig({ ...base, YOKE_RESTORE_BUDGET_CHARS: '10' })).toThrow(/YOKE_RESTORE_BUDGET_CHARS/);
});

it('accepts development overrides in development only', () => {
  const overrides = { ...base, YOKE_DEV_TOOL_RULES: rules, YOKE_DEV_TURN_ENV: '{"A":"b"}' };
  expect(loadConfig({ ...overrides, YOKE_ENV: 'development' })).toMatchObject({
    YOKE_DEV_TOOL_RULES: [{ server: '*', tool: '*', effect: 'allow' }],
    YOKE_DEV_TURN_ENV: { A: 'b' },
  });
  expect(() => loadConfig(overrides)).toThrow(/YOKE_DEV_TOOL_RULES[^]*YOKE_DEV_TURN_ENV/);
});

it('enables only the fake harness and stored subscriptions by itself, and only in development', () => {
  const development = { ...base, YOKE_ENV: 'development' };
  expect(loadConfig(base)).toMatchObject({
    YOKE_ENABLED_HARNESSES: [],
    YOKE_ALLOW_STORED_SUBSCRIPTIONS: false,
  });
  expect(loadConfig(development)).toMatchObject({
    YOKE_ENABLED_HARNESSES: ['fake'],
    YOKE_ALLOW_STORED_SUBSCRIPTIONS: true,
  });
  const chosen = { YOKE_ENABLED_HARNESSES: 'codex, claude-code', YOKE_ALLOW_STORED_SUBSCRIPTIONS: 'false' };
  expect(loadConfig({ ...development, ...chosen })).toMatchObject({
    YOKE_ENABLED_HARNESSES: ['codex', 'claude-code'],
    YOKE_ALLOW_STORED_SUBSCRIPTIONS: false,
  });
  expect(() => loadConfig({ ...base, YOKE_ENABLED_HARNESSES: 'codx' })).toThrow(/YOKE_ENABLED_HARNESSES/);
});

it('takes the address of the sign-in service only with its token', () => {
  const both = { YOKE_SIGN_IN_URL: 'http://sign-in:8082', YOKE_SIGN_IN_TOKEN: 'synthetic-sign-in-token' };
  expect(loadConfig({ ...base, ...both })).toMatchObject(both);
  for (const name of ['YOKE_SIGN_IN_URL', 'YOKE_SIGN_IN_TOKEN'] as const) {
    expect(() => loadConfig({ ...base, ...both, [name]: '' })).toThrow(new RegExp(name));
  }
});

it('does not start outside development without a key for secrets, or with the public one', () => {
  expect(() => loadConfig({ ...base, YOKE_SECRETS_KEK: '' })).toThrow(/YOKE_SECRETS_KEK/);
  const YOKE_SECRETS_KEK = 'dev-only:eW9rZS1kZXZlbG9wbWVudC1vbmx5LWtlay0wMDAwMDA=';
  expect(() => loadConfig({ ...base, YOKE_SECRETS_KEK })).toThrow(/YOKE_SECRETS_KEK: the development key/);
  expect(loadConfig({ ...base, YOKE_SECRETS_KEK, YOKE_ENV: 'development' }).YOKE_ENV).toBe('development');
});

it('allows commands and private addresses as connectors in development only, unless told', () => {
  const values = (env: object) => {
    const config = loadConfig({ ...base, ...env });
    return [config.YOKE_ALLOW_STDIO_CONNECTORS, config.YOKE_ALLOW_PRIVATE_CONNECTORS];
  };
  expect(values({})).toEqual([false, false]);
  expect(values({ YOKE_ENV: 'development' })).toEqual([true, true]);
  expect(values({ YOKE_ALLOW_STDIO_CONNECTORS: 'true' })).toEqual([true, false]);
  expect(values({ YOKE_ENV: 'development', YOKE_ALLOW_STDIO_CONNECTORS: 'false' })).toEqual([false, true]);
});

it('takes an address for pages only when a browser keeps it apart from the product', () => {
  const load = (YOKE_PORTS_URL: string) => () =>
    loadConfig({ ...base, YOKE_PUBLIC_URL: 'https://yoke.example.com', YOKE_PORTS_URL });
  expect(load('https://pages.example.net')().YOKE_PORTS_URL).toBe('https://pages.example.net');
  for (const [address, why] of [
    ['https://yoke.example.com', /must not share the name/],
    ['https://ports.yoke.example.com', /must not share the name/],
    ['https://example.com:8443', /must not share the name/],
    ['http://127.0.0.1:8080', /must be a name/],
    ['https://pages.example.net/ports', /must not have a path/],
  ] as const) {
    expect(load(address), address).toThrow(why);
  }
});

it('takes an address for SSH only when it is a host and a port', () => {
  const load = (YOKE_SSH_URL: string) => () => loadConfig({ ...base, YOKE_SSH_URL });
  expect(load('ssh://yoke.example.com:2222')().YOKE_SSH_URL).toBe('ssh://yoke.example.com:2222');
  for (const address of ['https://yoke.example.com', 'ssh://yoke@example.com', 'ssh://example.com/home']) {
    expect(load(address), address).toThrow(/YOKE_SSH_URL/);
  }
});

it('never repeats a value in an error', () => {
  const broken = {
    ...base,
    YOKE_ENV: 'development',
    YOKE_DEV_TURN_ENV: '{hunter2',
    YOKE_SESSION_SECRET: 'hunter2',
  };
  expect(() => loadConfig(broken)).toThrow(/^(?![^]*hunter2)[^]*YOKE_SESSION_SECRET[^]*YOKE_DEV_TURN_ENV/);
});
