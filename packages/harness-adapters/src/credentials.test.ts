import { HarnessAccountMode } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { credentialEmail, credentialProblem, loginVariables, secretEnvFor } from './credentials.ts';
import { getHarnessAdapter, registeredHarnessKinds } from './registry.ts';

describe('credentials of harness accounts', () => {
  it.each([
    ['claude-code', 'api_key', 'ANTHROPIC_API_KEY'],
    ['claude-code', 'subscription_stored', 'CLAUDE_CODE_OAUTH_TOKEN'],
    ['codex', 'api_key', 'OPENAI_API_KEY'],
    ['codex', 'subscription_stored', 'YOKE_CODEX_AUTH_JSON'],
    ['antigravity', 'api_key', 'GEMINI_API_KEY'],
    ['antigravity', 'subscription_stored', 'YOKE_AGY_TOKEN'],
    ['fake', 'api_key', 'FAKE_API_KEY'],
  ] as const)('%s with %s goes into %s', (harness, mode, variable) => {
    expect(secretEnvFor(harness, mode, 'synthetic')).toEqual({ [variable]: 'synthetic' });
    expect(loginVariables(harness)).toContain(variable);
  });

  it('covers exactly the modes that the adapters declare', () => {
    for (const harness of registeredHarnessKinds()) {
      const declared = getHarnessAdapter(harness).capabilities().authModes;
      const mapped = HarnessAccountMode.options.filter((mode) => {
        try {
          secretEnvFor(harness, mode, 'x');
          return true;
        } catch {
          return false;
        }
      });
      expect(mapped, harness).toEqual(declared.filter((mode) => mode !== 'subscription_in_session'));
    }
  });

  it('notices what was pasted wrongly, without repeating it', () => {
    expect(credentialProblem('claude-code', 'api_key', 'synthetic-key')).toBeNull();
    expect(credentialProblem('claude-code', 'api_key', 'export KEY=synthetic')).toMatch(/single key/);
    expect(credentialProblem('codex', 'subscription_stored', '{"tokens":{}}')).toBeNull();
    for (const text of ['synthetic-token', '[]', 'null']) {
      const problem = credentialProblem('codex', 'subscription_stored', text);
      expect(problem).toMatch(/auth\.json/);
      expect(problem).not.toContain(text);
    }
    expect(credentialProblem('antigravity', 'subscription_stored', '{ "token": 1 }')).toBeNull();
    expect(credentialProblem('antigravity', 'subscription_stored', '4/code')).toMatch(/token-unified/);
    expect(credentialProblem('fake', 'subscription_stored', 'x')).toBeNull();
  });

  it('knows whose login it is, when the login says so', () => {
    const file = JSON.stringify({ token: {}, id_token_email: 'person@example.test' });
    expect(credentialEmail('antigravity', file)).toBe('person@example.test');
    expect(credentialEmail('antigravity', '{"token":{}}')).toBeNull();
    expect(credentialEmail('antigravity', 'no JSON')).toBeNull();
    expect(credentialEmail('codex', file)).toBeNull();
  });
});
