import type { ConnectorView, HarnessKind, PluginView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Popover, PopoverContent, PopoverTrigger, Skeleton } from '@yoke/ui';
import { Blocks } from 'lucide-react';
import type { ReactNode } from 'react';
import { useConnectors } from '../../api/queries.ts';
import { choiceOf, ConnectorChoices, CredentialLink } from '../connectors/connector-choices.tsx';
import { SCOPE_NAMES } from '../connectors/connectors.ts';
import { ChoiceButton } from '../models/choice-button.tsx';
import { type RequiredServer, RequiredServers } from '../plugins/required-servers.tsx';
import { useOrg } from '../shell/org-context.ts';
import { Section } from './section.tsx';

export interface ConnectorsChoiceProps {
  /** Of the session to be. Some connectors are only for some. */
  harness: HarnessKind | undefined;
  selected: string[];
  onChange: (selected: string[]) => void;
  /** The plugins that the session will have. */
  plugins: readonly PluginView[];
  onRemovePlugins: (pluginIds: string[]) => void;
  /** The choice was refused. */
  invalid: boolean;
  className?: string;
}

const countOf = (count: number) =>
  count === 0 ? 'No connectors' : `${String(count)} ${count === 1 ? 'connector' : 'connectors'}`;

/** The servers that the chosen plugins bring to the session to be. */
function requiredByChoice(
  plugins: readonly PluginView[],
  connectors: readonly ConnectorView[],
  solve: (connector: ConnectorView) => ReactNode,
): RequiredServer[] {
  const found = new Map<string, RequiredServer>();
  for (const { id, name: plugin, servers } of plugins) {
    for (const { name, place, state, reason, connector: used } of servers) {
      const connector = connectors.find((one) => one.id === used?.id);
      if (place === 'connector' && !connector) continue;
      const key = connector?.id ?? `${id} ${name}`;
      const before = found.get(key);
      if (before?.plugins.some((one) => one.id === id)) continue;
      const where = connector
        ? `${connector.name}, ${SCOPE_NAMES[connector.scope].toLowerCase()}`
        : 'runs on the machine';
      found.set(key, {
        ...{ key, title: connector?.displayName ?? name, usable: state === 'ready' },
        about: `${where}${reason === null ? '' : `, ${reason}`}`,
        plugins: [...(before?.plugins ?? []), { id, name: plugin }],
        children: connector && solve(connector),
      });
    }
  }
  return [...found.values()];
}

/** What the agent can call. Optional, so a session can start while they are loading or cannot be loaded. */
export function ConnectorsChoice({
  harness,
  selected,
  onChange,
  plugins,
  onRemovePlugins,
  invalid,
  className,
}: ConnectorsChoiceProps) {
  const { slug, access } = useOrg();
  const connectors = useConnectors(slug);
  if (!access.useConnectors) return null;
  const all = connectors.data?.items ?? [];
  const required = requiredByChoice(plugins, all, (connector) => (
    <CredentialLink choice={choiceOf(connector, harness)} />
  ));
  // Those of plugins come with the plugin, and so does one that is there for the same address.
  const items = all.filter(({ id, plugin }) => plugin === null && !required.some(({ key }) => key === id));
  const own = items.filter(({ id }) => selected.includes(id));
  const names = [...own.map(({ displayName }) => displayName), ...required.map(({ title }) => title)];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ChoiceButton
          label="Connectors"
          value={countOf(connectors.data ? names.length : selected.length)}
          hint={names.length === 0 ? 'What the agent can call besides its own tools' : names.join(', ')}
          icon={Blocks}
          invalid={invalid}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Connectors"
        className="max-h-[min(--spacing(80),var(--radix-popover-content-available-height))] w-96 overflow-y-auto"
      >
        <Section
          title="Connectors"
          hint="What the agent can call, with your credentials. You can change it during the session."
        >
          {connectors.isPending ? (
            <div role="status">
              <span className="sr-only">Loading the connectors</span>
              <Skeleton className="w-1/2" />
            </div>
          ) : !connectors.data ? (
            <p className="text-muted-foreground">
              The connectors could not be loaded. You can add them later in the session.
            </p>
          ) : items.length === 0 && required.length > 0 ? null : items.length === 0 ? (
            <p className="text-muted-foreground">
              There are none yet.{' '}
              <Link
                to="/o/$orgSlug/settings/connectors/new"
                params={{ orgSlug: slug }}
                className="rounded-sm text-foreground underline underline-offset-4"
              >
                Add a connector
              </Link>
            </p>
          ) : (
            <ConnectorChoices
              label="Connectors"
              choices={items.map((connector) => choiceOf(connector, harness))}
              selected={selected}
              onChange={onChange}
            />
          )}
          <RequiredServers servers={required} onRemove={onRemovePlugins} />
        </Section>
      </PopoverContent>
    </Popover>
  );
}
