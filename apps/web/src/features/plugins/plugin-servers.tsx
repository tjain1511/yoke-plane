import type { PluginRemoteServer, PluginServerView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert } from '@yoke/ui';
import { useConnectorAddressKind } from '../../api/harness-connectors-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';

/** What each server costs, wherever somebody decides about a plugin. */
export const SERVERS_COST =
  'Each of them adds the descriptions of its tools to every request to the model, which costs tokens.';

export const notReady = (servers: readonly PluginServerView[]): PluginServerView[] =>
  servers.filter(({ state }) => state !== 'ready');

const LINK = 'touch-target relative justify-self-start rounded-sm underline underline-offset-4';

/** To where the person can solve it, if that is a place of its own. */
function Solve({
  server: { name, state, connector, place },
  pluginId,
}: {
  server: PluginServerView;
  /** Absent on the page of the plugin itself. */
  pluginId?: string | undefined;
}) {
  const { slug: orgSlug } = useOrg();
  if (connector && (state === 'needs_sign_in' || state === 'needs_credential' || state === 'disabled')) {
    const [text, label] =
      state === 'needs_sign_in'
        ? ['Sign in', `Sign in to ${connector.displayName}`]
        : state === 'needs_credential'
          ? ['Add a credential', `Add a credential for ${connector.displayName}`]
          : ['Open connector', `Open connector ${connector.displayName}`];
    return (
      <Link
        to="/o/$orgSlug/settings/connectors/$connectorId"
        params={{ orgSlug, connectorId: connector.id }}
        aria-label={label}
        className={LINK}
      >
        {text}
      </Link>
    );
  }
  if (place === 'connector' && state === 'missing' && pluginId !== undefined) {
    return (
      <Link
        to="/o/$orgSlug/settings/plugins/$pluginId"
        params={{ orgSlug, pluginId }}
        aria-label={`Open the plugin to add a connector for ${name}`}
        className={LINK}
      >
        Open the plugin
      </Link>
    );
  }
  return null;
}

/** What a plugin does not work without yet. Nothing when all is there. */
export function ServerProblems({
  plugin,
  servers,
  pluginId,
}: {
  plugin: string;
  servers: readonly PluginServerView[];
  pluginId?: string;
}) {
  const problems = notReady(servers);
  if (problems.length === 0) return null;
  return (
    <ul aria-label={`What ${plugin} still needs`} className="grid gap-1 text-xs">
      {problems.map((server) => (
        <li key={`${server.place} ${server.name}`} className="grid gap-0.5 wrap-anywhere">
          <span>
            <span className="font-medium">Not ready</span>, MCP server{' '}
            <span className="font-mono">{server.name}</span>: {server.reason}
          </span>
          <Solve server={server} pluginId={pluginId} />
        </li>
      ))}
    </ul>
  );
}

/** On the page of a plugin, above everything else. */
export const NotReady = ({ plugin, servers }: { plugin: string; servers: readonly PluginServerView[] }) =>
  notReady(servers).length > 0 && (
    <Alert variant="warning" title="This plugin is not ready">
      <div className="grid gap-2">
        <p>Sessions can have it, but it does not work as intended before this is solved.</p>
        <ServerProblems plugin={plugin} servers={servers} />
      </div>
    </Alert>
  );

/** What comes with a plugin that somebody can choose, and what it still needs. */
export const ServersOfChoice = ({
  plugin,
  pluginId,
  servers,
}: {
  plugin: string;
  pluginId: string;
  servers: readonly PluginServerView[];
}) =>
  servers.length > 0 && (
    <div className="grid gap-1 text-xs">
      <p className="text-muted-foreground wrap-anywhere">
        Brings {servers.length === 1 ? 'the MCP server' : `${String(servers.length)} MCP servers:`}{' '}
        <span className="font-mono">{servers.map(({ name }) => name).join(', ')}</span>
      </p>
      <ServerProblems plugin={plugin} servers={servers} pluginId={pluginId} />
    </div>
  );

/** What one will have to do for a server, before the plugin is added. */
export function AddressNeeds({ server: { url, headers = [] } }: { server: PluginRemoteServer }) {
  const { slug } = useOrg();
  const isKnown = headers.length > 0 || url.includes('${');
  const kind = useConnectorAddressKind(slug, isKnown ? null : url);
  const text = url.includes('${')
    ? 'Its address has a value of the machine in it. It needs a connector of its own, with the whole address.'
    : headers.length > 0
      ? `Needs a credential, for ${headers.join(', ')}. You can add it after this.`
      : kind.isPending
        ? 'Asking how one signs in…'
        : {
            open: 'Needs no sign-in.',
            sign_in: 'Needs a sign-in. You can do that after this.',
            own_application: 'Needs a sign-in, and an application that somebody registers there first.',
            unknown: 'Needs a sign-in, and does not say how. You can set it up after this.',
            unreachable: 'It could not be reached, so nobody knows yet how one signs in.',
          }[kind.data?.kind ?? 'unreachable'];
  return <span className="text-xs text-muted-foreground">{text}</span>;
}

/** The state of one server, for its line on the page of the plugin. */
export const stateOf = ({ state, reason }: PluginServerView): string =>
  state === 'ready' ? 'Ready' : sentence(reason ?? 'It is not ready');
