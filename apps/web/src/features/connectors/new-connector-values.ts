import {
  type ConnectorAuth,
  type ConnectorCredentialMode,
  type ConnectorScope,
  type ConnectorTransport,
  CreateConnector,
} from '@yoke/contracts';
import { sentence } from '../../lib/format.ts';

/** What the form holds. Everything typed is text; none of it is secret. */
export interface NewConnectorValues {
  scope: ConnectorScope;
  transport: ConnectorTransport;
  url: string;
  command: string;
  /** One argument per line. */
  args: string;
  /** One `NAME=value` per line. */
  environment: string;
  auth: ConnectorAuth;
  headerName: string;
  credentialVariable: string;
  credentialMode: ConnectorCredentialMode;
  displayName: string;
  name: string;
}
export type NewConnectorField = keyof NewConnectorValues;
export type Problems = Partial<Record<NewConnectorField, string>>;

export const EMPTY: NewConnectorValues = {
  scope: 'personal',
  transport: 'http',
  url: '',
  command: '',
  args: '',
  environment: '',
  auth: 'bearer_token',
  headerName: '',
  credentialVariable: '',
  credentialMode: 'per_user',
  displayName: '',
  name: '',
};

/** The steps before the connector exists, and what is asked in each. */
export const FIELDS_OF_STEP: readonly (readonly NewConnectorField[])[] = [
  ['scope', 'credentialMode'],
  ['transport', 'url', 'command', 'args', 'environment'],
  ['auth', 'headerName', 'credentialVariable'],
  ['displayName', 'name'],
];

const lines = (text: string) => text.split('\n').filter((line) => line.trim() !== '');

const variables = (text: string) =>
  Object.fromEntries(
    lines(text).map((line) => {
      const [name = '', ...value] = line.split('=');
      return [name.trim(), value.join('=')];
    }),
  );

function toCandidate(values: NewConnectorValues) {
  const { scope, transport, auth, displayName, name } = values;
  const common = {
    scope,
    auth,
    displayName,
    name,
    credentialMode: scope === 'personal' || auth === 'none' ? 'per_user' : values.credentialMode,
  };
  return transport === 'http'
    ? {
        ...common,
        transport,
        url: values.url.trim(),
        ...(auth === 'static_header' && { headerName: values.headerName.trim() }),
      }
    : {
        ...common,
        transport,
        command: values.command.trim(),
        args: lines(values.args),
        environment: variables(values.environment),
        ...(auth === 'bearer_token' && { credentialVariable: values.credentialVariable.trim() }),
      };
}

const MISSING: Partial<Record<NewConnectorField, string>> = {
  url: 'Enter the address of the MCP server.',
  command: 'Enter the command.',
  headerName: 'Enter the name of the header.',
  credentialVariable: 'Enter the name of the variable.',
  displayName: 'Enter a name.',
  name: 'Enter a short name.',
};

export const isField = (path: unknown): path is NewConnectorField =>
  typeof path === 'string' && path in EMPTY;

/** What the contract does not accept, at the field where it can be corrected. */
export function check(
  values: NewConnectorValues,
): { ok: true; input: CreateConnector } | { ok: false; problems: Problems } {
  const parsed = CreateConnector.safeParse(toCandidate(values));
  if (parsed.success) return { ok: true, input: parsed.data };
  const problems: Problems = {};
  for (const { path, message } of parsed.error.issues) {
    const [field] = path;
    if (!isField(field)) continue;
    const empty = values[field].trim() === '';
    problems[field] ??= (empty ? MISSING[field] : undefined) ?? sentence(message);
  }
  return { ok: false, problems };
}

export const problemsIn = (step: number, problems: Problems): Problems =>
  Object.fromEntries(
    (FIELDS_OF_STEP[step] ?? []).flatMap((field) => (problems[field] ? [[field, problems[field]]] : [])),
  );

/** The first step that has something to correct. */
export const stepOf = (problems: Problems): number =>
  FIELDS_OF_STEP.findIndex((fields) => fields.some((field) => problems[field] !== undefined));

/** A short name that the rules accept, from what people call the connector. */
export const suggestName = (displayName: string): string =>
  displayName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 24)
    .replace(/-+$/, '');
