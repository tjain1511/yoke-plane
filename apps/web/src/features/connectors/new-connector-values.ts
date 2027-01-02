import {
  type ConnectorAuth,
  type ConnectorCredentialMode,
  type ConnectorScope,
  type ConnectorTransport,
  CreateConnector,
  type HarnessKind,
  type PluginRemoteServer,
  type PluginView,
} from '@yoke/contracts';
import { sentence } from '../../lib/format.ts';

/** What the form holds. Everything typed is text; none of it is secret. */
export interface NewConnectorValues {
  scope: ConnectorScope;
  transport: ConnectorTransport;
  url: string;
  /** Whose own program connects. Empty: the gateway does, for every harness. */
  harnesses: HarnessKind[];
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
  harnesses: [],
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

/** The server of a plugin that the connector is for. */
export interface OfPlugin {
  plugin: Pick<PluginView, 'id' | 'name' | 'scope'>;
  server: PluginRemoteServer;
  /** The connector that the plugin has for it already. The new one takes its place. */
  replaces?: { name: string; displayName: string } | undefined;
}

/** What is known from the plugin. Of the headers it wants, the names say how it is signed in to. */
export function valuesFor({ plugin, server, replaces }: OfPlugin): NewConnectorValues {
  const displayName = replaces?.displayName ?? `${plugin.name} ${server.name}`;
  const [header, ...others] = server.headers ?? [];
  const own = header !== undefined && others.length === 0 && header.toLowerCase() !== 'authorization';
  return {
    ...EMPTY,
    ...{ url: server.url, displayName, name: replaces?.name ?? suggestName(displayName) },
    scope: plugin.scope === 'personal' ? 'personal' : 'organization',
    ...(own && { auth: 'static_header', headerName: header }),
    ...(server.headers?.length === 0 && { auth: 'oauth' }),
  };
}

/** The steps before the connector exists, and what is asked in each. */
export const FIELDS_OF_STEP: readonly (readonly NewConnectorField[])[] = [
  ['scope', 'credentialMode'],
  ['transport', 'url', 'harnesses', 'command', 'args', 'environment'],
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

function toCandidate(values: NewConnectorValues, of?: OfPlugin) {
  const { scope, transport, auth, displayName, name } = values;
  const ofHarness = transport === 'http' && values.harnesses.length > 0;
  const common = {
    scope,
    auth,
    displayName,
    name,
    credentialMode: scope === 'personal' || auth === 'none' || ofHarness ? 'per_user' : values.credentialMode,
  };
  return transport === 'http'
    ? {
        ...common,
        transport,
        url: values.url.trim(),
        ...(ofHarness && { harnesses: values.harnesses }),
        ...(of && {
          plugin: { id: of.plugin.id, server: of.server.name, ...(of.replaces && { replace: true }) },
        }),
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
  of?: OfPlugin,
): { ok: true; input: CreateConnector } | { ok: false; problems: Problems } {
  const parsed = CreateConnector.safeParse(toCandidate(values, of));
  if (parsed.success) return { ok: true, input: parsed.data };
  const problems: Problems = {};
  for (const { path, message } of parsed.error.issues) {
    const [field] = path;
    if (!isField(field)) continue;
    const value = values[field];
    const empty = typeof value === 'string' ? value.trim() === '' : value.length === 0;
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
