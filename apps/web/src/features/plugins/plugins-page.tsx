import type { PluginView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, Card, CardContent, EmptyState, PageHeader } from '@yoke/ui';
import { Blocks, Plus } from 'lucide-react';
import { usePlugins } from '../../api/plugins-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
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
        actions={add}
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
            <ul aria-label="Plugins" className="grid gap-4">
              {items.map((plugin) => (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  project={projects.data?.items.find(({ id }) => id === plugin.projectId)?.name}
                />
              ))}
            </ul>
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
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 font-mono text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/plugins/$pluginId"
                params={{ orgSlug: slug, pluginId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm wrap-anywhere after:absolute after:inset-0"
              >
                {name}
              </Link>
            </h2>
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              {onByDefault && <Badge variant="info">On by default</Badge>}
              <Badge variant="outline">
                {SCOPE_NAMES[scope]}
                {project !== undefined && `: ${project}`}
              </Badge>
              <EnabledBadge disabled={status === 'disabled'} />
            </span>
          </div>
          {contents.description !== '' && <p className="text-sm wrap-anywhere">{contents.description}</p>}
          <Facts
            wide
            label={`About ${name}`}
            facts={[
              { name: 'Has', value: partsText(contents) },
              { name: 'Version', value: String(version) },
              { name: 'Source', value: originText(origin) },
            ]}
          />
        </CardContent>
      </Card>
    </li>
  );
}
