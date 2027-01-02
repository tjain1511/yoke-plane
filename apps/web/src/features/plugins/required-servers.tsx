import type { SessionConnectorView, SessionPluginView } from '@yoke/contracts';
import { Alert, Badge, Button, Checkbox } from '@yoke/ui';
import { Lock } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { usePutSessionPlugins } from '../../api/plugins-queries.ts';
import { AskBefore } from '../chat/activity-controls.tsx';
import { SCOPE_NAMES } from '../connectors/connectors.ts';

export interface RequiredServer {
  key: string;
  title: string;
  /** Where it is and how it is doing. */
  about: string;
  usable: boolean;
  plugins: { id: string; name: string }[];
  /** A way to solve what it lacks. */
  children?: ReactNode;
}

/** The servers that a session has because its plugins need them. */
export function serversOfPlugins(
  connectors: readonly SessionConnectorView[],
  plugins: readonly SessionPluginView[],
  solve: (connectorId: string) => ReactNode,
): RequiredServer[] {
  return [
    ...connectors
      .filter(({ requiredBy }) => requiredBy.length > 0)
      .map(({ id, name, displayName, scope, status, needsCredential, harnesses, requiredBy }) => ({
        ...{ key: id, title: displayName, children: solve(id) },
        about: [
          name,
          SCOPE_NAMES[scope].toLowerCase(),
          ...(harnesses ? ['connects from the harness'] : []),
          ...(status === 'disabled'
            ? ['disabled']
            : needsCredential
              ? [harnesses ? 'without a sign-in' : 'without a credential']
              : []),
        ].join(', '),
        usable: status === 'active' && !needsCredential,
        plugins: [...new Map(requiredBy.map(({ id: plugin, name: by }) => [plugin, by]))].map(
          ([plugin, by]) => ({ id: plugin, name: by }),
        ),
      })),
    ...plugins.flatMap(({ id, name: plugin, servers }) =>
      servers
        .filter(({ place }) => place === 'machine')
        .map(({ name, state, reason }) => ({
          ...{ key: `${id} ${name}`, title: name, usable: state === 'ready' },
          about: `runs on the machine${reason === null ? '' : `, ${reason}`}`,
          plugins: [{ id, name: plugin }],
        })),
    ),
  ];
}

const named = (plugins: RequiredServer['plugins']) => plugins.map(({ name }) => name).join(', ');

/** Nobody can take one of them away: the plugin would not work. */
export function RequiredServers({
  servers,
  onRemove,
  busy = false,
}: {
  servers: readonly RequiredServer[];
  /** Takes the plugins of a server out. Absent for whoever cannot. */
  onRemove?: ((pluginIds: string[]) => void) | undefined;
  busy?: boolean;
}) {
  const listId = useId();
  if (servers.length === 0) return null;
  const title = 'MCP servers of plugins';
  return (
    <section aria-labelledby={listId} className="grid grid-cols-1 gap-2">
      <p id={listId} className="text-xs font-medium text-muted-foreground">
        {title}
      </p>
      <ul aria-labelledby={listId} className="grid grid-cols-1 gap-3">
        {servers.map(({ key, title: name, about, usable, plugins, children }, index) => {
          const hintId = `${listId}-${String(index)}`;
          return (
            <li key={key} className="flex items-start gap-2">
              <div className="grid min-w-0 flex-1 justify-items-start gap-1 pt-px">
                <span className="font-medium wrap-anywhere">{name}</span>
                <Badge variant="outline">
                  <Lock aria-hidden />
                  Required by {named(plugins)}
                </Badge>
                <p id={hintId} className="text-xs text-muted-foreground wrap-anywhere">
                  {about}. {plugins.length === 1 ? 'The plugin does' : 'The plugins do'} not work without it,
                  so it cannot be taken away by itself.
                </p>
                {children}
                {!usable && <Badge variant="warning">Not usable</Badge>}
                {onRemove && (
                  <AskBefore
                    title={plugins.length === 1 ? `Remove ${named(plugins)}?` : 'Remove these plugins?'}
                    description={`The session loses ${named(plugins)} with everything that came with ${plugins.length === 1 ? 'it' : 'them'}, also the servers that nothing else needs. You can choose ${plugins.length === 1 ? 'it' : 'them'} again.`}
                    action="Remove"
                    cancel="Keep"
                    onConfirm={() => {
                      onRemove(plugins.map(({ id }) => id));
                    }}
                  >
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busy}
                      aria-label={`Remove the ${plugins.length === 1 ? 'plugin' : 'plugins'} ${named(plugins)}`}
                    >
                      {plugins.length === 1 ? 'Remove the plugin' : 'Remove the plugins'}
                    </Button>
                  </AskBefore>
                )}
              </div>
              <Checkbox
                checked
                // Not `disabled`: whoever gets there with the keyboard should hear why.
                aria-disabled
                className="mt-0.5 cursor-not-allowed opacity-50"
                aria-label={name}
                aria-describedby={hintId}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The same in the details of a session, where its owner can take a plugin out. */
export function RequiredInSession({
  org,
  sessionId,
  servers,
  granted,
  canChange,
}: {
  org: string;
  sessionId: string;
  servers: readonly RequiredServer[];
  /** Undefined as long as they are not known, so that none is lost. */
  granted: readonly SessionPluginView[] | undefined;
  canChange: boolean;
}) {
  const put = usePutSessionPlugins(org, sessionId);
  return (
    <>
      <RequiredServers
        servers={servers}
        busy={put.isPending}
        onRemove={
          canChange && granted
            ? (pluginIds) => {
                put.mutate(granted.map(({ id }) => id).filter((id) => !pluginIds.includes(id)));
              }
            : undefined
        }
      />
      {put.isError && (
        <Alert variant="destructive" title="The plugin was not removed">
          {errorMessage(put.error)}
        </Alert>
      )}
    </>
  );
}
