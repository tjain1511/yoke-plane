import type { PluginView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, EmptyState, List, ListRow, PageHeader } from '@yoke/ui';
import { Blocks, Plus } from 'lucide-react';
import { usePlugins } from '../../api/plugins-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { originText, SCOPE_NAMES } from '../skills/skills.ts';
import { partsText } from './plugins.ts';

export function PluginsPage() {
  useDocumentTitle('Plugins');
  const { access } = useOrg();
  if (!access.usePlugins) return <NoPermission need="the member role to use plugins" />;
  return <Plugins />;
}

function Plugins() {
  const { slug } = useOrg();
  const plugins = usePlugins(slug);
  const projects = useProjects(slug);
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/plugins/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Add plugin
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Plugins"
        description="Skills, commands, subagents, hooks and MCP servers that somebody packed together."
        action={plugins.data?.items.length === 0 ? undefined : add}
      />
      <Loaded query={plugins} failure="The plugins could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={Blocks}
              title="No plugin yet"
              description="A plugin extends agents in one step. Add one from a repository or from your computer."
              action={add}
            />
          ) : (
            <List label="Plugins">
              {items.map((plugin) => (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  project={projects.data?.items.find(({ id }) => id === plugin.projectId)?.name}
                />
              ))}
            </List>
          )
        }
      </Loaded>
    </>
  );
}

function PluginRow({ plugin, project }: { plugin: PluginView; project: string | undefined }) {
  const { slug } = useOrg();
  const { id, name, contents, scope, status, onByDefault, version, origin } = plugin;
  return (
    <ListRow
      linked
      title={
        <Link to="/o/$orgSlug/settings/plugins/$pluginId" params={{ orgSlug: slug, pluginId: id }}>
          <span className="font-mono">{name}</span>
        </Link>
      }
      status={
        <>
          <Badge variant="outline">
            {SCOPE_NAMES[scope]}
            {project !== undefined && `: ${project}`}
          </Badge>
          <EnabledBadge disabled={status === 'disabled'} />
          {onByDefault && <Badge variant="info">On by default</Badge>}
        </>
      }
      description={contents.description}
      meta={[partsText(contents), `Version ${String(version)}`, originText(origin)]}
    />
  );
}
