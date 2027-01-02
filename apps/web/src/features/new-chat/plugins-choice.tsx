import { Link } from '@tanstack/react-router';
import { LoadingRows, Popover, PopoverContent, PopoverTrigger } from '@yoke/ui';
import { Puzzle } from 'lucide-react';
import { usePlugins } from '../../api/plugins-queries.ts';
import { ChoiceButton } from '../models/choice-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SkillChoices } from '../skills/skill-choices.tsx';
import { defaultSkills, fitsProject } from '../skills/skills.ts';
import { withServers } from '../plugins/plugin-choice.tsx';
import { Section } from './section.tsx';

export interface PluginsChoiceProps {
  projectId: string | undefined;
  /** Null: nobody has chosen, so the session gets those that are on by default. */
  selected: string[] | null;
  onChange: (selected: string[]) => void;
  /** The choice was refused. */
  invalid: boolean;
  className?: string;
}

const countOf = (count: number) =>
  count === 0 ? 'No plugins' : `${String(count)} ${count === 1 ? 'plugin' : 'plugins'}`;

/** What extends the agent. Optional, so a session can start while they are loading. */
export function PluginsChoice({ projectId, selected, onChange, invalid, className }: PluginsChoiceProps) {
  const { slug, access } = useOrg();
  const plugins = usePlugins(slug, { enabled: access.usePlugins });
  if (!access.usePlugins) return null;
  const items = (plugins.data?.items ?? []).filter((plugin) => fitsProject(plugin, projectId));
  const chosen = selected ?? defaultSkills(items, projectId);
  const names = items.filter(({ id }) => chosen.includes(id)).map(({ name }) => name);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ChoiceButton
          label="Plugins"
          value={countOf(chosen.length)}
          hint={
            names.length === 0
              ? 'Skills, commands, hooks and MCP servers that somebody packed together'
              : names.join(', ')
          }
          icon={Puzzle}
          invalid={invalid}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Plugins"
        className="max-h-[min(--spacing(80),var(--radix-popover-content-available-height))] w-96 overflow-y-auto"
      >
        <Section
          title="Plugins"
          hint="Skills, commands, hooks and MCP servers in one. You can change it during the session."
        >
          {plugins.isPending ? (
            <LoadingRows label="Loading the plugins" rows={2} />
          ) : !plugins.data ? (
            <p className="text-muted-foreground">
              The plugins could not be loaded. The session starts with those that are on by default.
            </p>
          ) : items.length === 0 ? (
            <p className="text-muted-foreground">
              There are none yet.{' '}
              <Link
                to="/o/$orgSlug/settings/plugins/new"
                params={{ orgSlug: slug }}
                className="rounded-sm text-foreground underline underline-offset-4"
              >
                Add a plugin
              </Link>
            </p>
          ) : (
            <SkillChoices
              label="Plugins"
              choices={items.map(withServers)}
              selected={chosen}
              onChange={onChange}
            />
          )}
        </Section>
      </PopoverContent>
    </Popover>
  );
}
