import type { HarnessAccountMode, HarnessKind } from '@yoke/contracts';
import { Field, SecretInput, SecretTextarea } from '@yoke/ui';
import type { ReactNode } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';

const Code = ({ children }: { children: string }) => (
  <code className="rounded-sm bg-muted px-1 py-0.5 font-mono break-words">{children}</code>
);

interface Credential {
  label: string;
  help: ReactNode;
  /** A file, which has several lines. */
  file?: true;
}

const apiKeyFrom = (vendor: string): Credential => ({
  label: 'API key',
  help: `Create a key in ${vendor} and paste it here. Usage is billed to that account.`,
});

/** What the API expects for each harness and mode, and how to get it. */
const CREDENTIALS: Record<Exclude<HarnessKind, 'fake'>, Record<HarnessAccountMode, Credential>> = {
  'claude-code': {
    api_key: apiKeyFrom('the Claude Console'),
    subscription_stored: {
      label: 'Token',
      help: (
        <>
          On your own computer, run <Code>claude setup-token</Code>, sign in, and paste the token that it
          prints.
        </>
      ),
      file: true,
    },
  },
  codex: {
    api_key: apiKeyFrom('the OpenAI platform'),
    subscription_stored: {
      label: 'Login file',
      help: (
        <>
          On your own computer, run <Code>codex login</Code>, then paste the whole content of{' '}
          <Code>~/.codex/auth.json</Code>.
        </>
      ),
      file: true,
    },
  },
  antigravity: {
    api_key: apiKeyFrom('Google AI Studio'),
    subscription_stored: {
      label: 'Token file',
      help: (
        <>
          On your own computer, run <Code>agy login</Code> and sign in, then paste the whole content of{' '}
          <Code>~/.gemini/antigravity-cli/antigravity-oauth-token-unified</Code>.
        </>
      ),
      file: true,
    },
  },
};

export interface CredentialFieldProps {
  harness: HarnessKind;
  mode: HarnessAccountMode;
  error: string | undefined;
  field: UseFormRegisterReturn;
}

export function CredentialField({ harness, mode, error, field }: CredentialFieldProps) {
  if (harness === 'fake') return null;
  const { label, help, file } = CREDENTIALS[harness][mode];
  return (
    <Field
      label={label}
      required
      error={error}
      hint={<>{help} It is stored encrypted and never shown again.</>}
    >
      {file ? <SecretTextarea rows={4} {...field} /> : <SecretInput {...field} />}
    </Field>
  );
}
