import type { PluginView } from '@yoke/contracts';
import { usePlugins } from '../../api/plugins-queries.ts';
import { useOrg } from '../shell/org-context.ts';
import { defaultSkills, fitsProject } from '../skills/skills.ts';

/** The plugins that a session to be will have. `selected` is null when nobody chose any. */
export function useChosenPlugins(
  projectId: string | undefined,
  selected: readonly string[] | null,
): PluginView[] {
  const { slug, access } = useOrg();
  const plugins = usePlugins(slug, { enabled: access.usePlugins });
  const items = (plugins.data?.items ?? []).filter((plugin) => fitsProject(plugin, projectId));
  const chosen = selected ?? defaultSkills(items, projectId);
  return items.filter(({ id }) => chosen.includes(id));
}
