import type { Session, SessionPluginView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, LoadingRows } from '@yoke/ui';
import { Blocks } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { usePutSessionPlugins, useSessionPlugins, usePlugins } from '../../api/plugins-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useOrg } from '../shell/org-context.ts';
import { SkillChoices } from '../skills/skill-choices.tsx';
import { notReady, ServersOfChoice } from '../plugins/plugin-servers.tsx';
import { withServers } from '../plugins/plugin-choice.tsx';
import { fitsProject, SCOPE_NAMES } from '../skills/skills.ts';
import { ExpandableRow, namesOf, type RowState } from './panel-row.tsx';

interface PluginsRowProps extends RowState {
  org: string;
  session: Session;
  access: SessionAccess;
}

/** The plugins of this session, and for its owner a way to change them. */
export function PluginsRow({ org, session, access, ...row }: PluginsRowProps) {
  const plugins = useSessionPlugins(org, session.id);
  const canChange = access === 'write' && session.status === 'open';
  const granted = plugins.data?.items;
  if (!canChange && !plugins.isError && !granted?.length) return null;
  const problem =
    !granted && plugins.isError
      ? 'They could not be loaded'
      : granted?.some(({ status, servers }) => status === 'disabled' || notReady(servers).length > 0)
        ? 'Not all of them are ready'
        : null;
  return (
    <ExpandableRow
      {...row}
      icon={Blocks}
      label="Plugins"
      summary={granted ? namesOf(granted.map(({ name }) => name)) : plugins.isError ? 'Not loaded' : ''}
      count={granted?.length ?? 0}
      problem={problem}
    >
      {plugins.isError && !granted ? (
        <Alert variant="destructive" title="The plugins could not be loaded">
          {errorMessage(plugins.error)}
        </Alert>
      ) : !granted ? (
        <Loading />
      ) : canChange ? (
        <Change org={org} session={session} granted={granted} />
      ) : (
        <Granted granted={granted} />
      )}
    </ExpandableRow>
  );
}

const Loading = () => <LoadingRows label="Loading the plugins" rows={2} />;

const isWithoutConnectors = ({ withoutConnectors, contents }: SessionPluginView) =>
  withoutConnectors && contents.remoteServers.length > 0;

/** Why the agent does not have what the page of the plugin promises. */
const WithoutConnectors = ({ granted, canChange }: { granted: SessionPluginView[]; canChange: boolean }) => {
  const names = granted.filter(isWithoutConnectors).map(({ name }) => name);
  return (
    names.length > 0 && (
      <Alert title={`Without the connectors of ${names.join(', ')}`}>
        The plugin was given to this session with a right that does not cover connectors, for example by an
        API token.{canChange && ' To have them, take the plugin out and choose it again.'}
      </Alert>
    )
  );
};

const Granted = ({ granted }: { granted: SessionPluginView[] }) => (
  <>
    <ul aria-label="Plugins" className="grid gap-3">
      {granted.map(({ id, name, contents, scope, status, servers }) => (
        <li key={id} className="grid gap-0.5">
          <span className="font-mono font-medium wrap-anywhere">{name}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
            {SCOPE_NAMES[scope]}
            {status === 'disabled' ? ', disabled' : ''}. {contents.description}
          </span>
          {status === 'active' && <ServersOfChoice plugin={name} pluginId={id} servers={servers} />}
        </li>
      ))}
    </ul>
    <WithoutConnectors granted={granted} canChange={false} />
    <p className="text-xs text-muted-foreground">Only the owner of an open session can change them.</p>
  </>
);

function Change({ org, session, granted }: { org: string; session: Session; granted: SessionPluginView[] }) {
  const catalogue = usePlugins(org);
  const { slug } = useOrg();
  const put = usePutSessionPlugins(org, session.id);
  if (catalogue.isPending) return <Loading />;
  const known = (catalogue.data?.items ?? []).filter((plugin) => fitsProject(plugin, session.projectId));
  const choices = [
    ...known,
    // The catalogue may not have loaded. What the session has can be taken away all the same.
    ...granted.filter(({ id }) => !known.some((plugin) => plugin.id === id)),
  ].map((plugin) => {
    // What the session has is known for this very session: its harness, its variables and its owner.
    const held = granted.find(({ id }) => id === plugin.id);
    return withServers(held ? { ...plugin, servers: held.servers } : plugin);
  });
  return (
    <>
      {catalogue.isError && !catalogue.data && (
        <Alert variant="destructive" title="Other plugins could not be loaded">
          {errorMessage(catalogue.error)}
        </Alert>
      )}
      {choices.length === 0 ? (
        <p>
          There are no plugins yet.{' '}
          <Link
            to="/o/$orgSlug/settings/plugins"
            params={{ orgSlug: slug }}
            className="rounded-sm underline underline-offset-4"
          >
            Open plugins
          </Link>
        </p>
      ) : (
        <SkillChoices
          label="Plugins"
          choices={choices}
          selected={granted.map(({ id }) => id)}
          busy={put.isPending}
          onChange={(selected) => {
            put.mutate(selected);
          }}
        />
      )}
      <WithoutConnectors granted={granted} canChange />
      {put.isError && (
        <Alert variant="destructive" title="The plugins were not changed">
          {errorMessage(put.error)}
        </Alert>
      )}
      {choices.length > 0 && (
        <p className="text-xs text-muted-foreground">
          A change applies from the next turn on. The MCP servers of a plugin come and go with it.
        </p>
      )}
    </>
  );
}
