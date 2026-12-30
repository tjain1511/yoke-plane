import type { WorkspaceRepository } from '@yoke/contracts';
import { IconButton, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@yoke/ui';
import { Columns2, Rows3, WrapText } from 'lucide-react';
import { useWorkspace } from '../../api/workspace-queries.ts';
import { useWorkspaceContext } from './workspace-context.ts';

/** Long lines go on below instead of beyond the edge. */
export function WrapToggle() {
  const { preferences, prefer } = useWorkspaceContext();
  return (
    <IconButton
      label="Wrap long lines"
      aria-pressed={preferences.wrap}
      variant={preferences.wrap ? 'secondary' : 'ghost'}
      className="size-7"
      onClick={() => {
        prefer({ wrap: !preferences.wrap });
      }}
    >
      <WrapText aria-hidden />
    </IconButton>
  );
}

/** Before and after in two columns, or in one. */
export function LayoutToggle() {
  const { preferences, prefer } = useWorkspaceContext();
  const isSplit = preferences.layout === 'split';
  return (
    <IconButton
      label="Before and after side by side"
      aria-pressed={isSplit}
      variant={isSplit ? 'secondary' : 'ghost'}
      className="size-7"
      onClick={() => {
        prefer({ layout: isSplit ? 'unified' : 'split' });
      }}
    >
      {isSplit ? <Columns2 aria-hidden /> : <Rows3 aria-hidden />}
    </IconButton>
  );
}

interface ChoiceProps<Value extends string> {
  label: string;
  value: Value;
  options: readonly { value: Value; name: string }[];
  onChange: (value: Value) => void;
}

/** One of a few, small enough for a toolbar. */
export function Choice<Value extends string>({ label, value, options, onChange }: ChoiceProps<Value>) {
  // The library has no empty value, and the workspace itself is a repository with an empty path.
  const keyOf = (one: Value) => `=${one}`;
  return (
    <Select
      value={keyOf(value)}
      onValueChange={(key) => {
        const chosen = options.find((option) => keyOf(option.value) === key);
        if (chosen) onChange(chosen.value);
      }}
    >
      <SelectTrigger aria-label={label} className="h-8 w-auto max-w-56 px-2 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-w-[90vw]">
        {options.map((option) => (
          <SelectItem key={option.value} value={keyOf(option.value)}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** What the machine has checked out. What the control plane kept of it, while the machine cannot answer. */
export function useRepositories() {
  const { org, session, outputs } = useWorkspaceContext();
  const { available } = outputs.files;
  const query = useWorkspace(org, session.id, available ? { kind: 'overview' } : null, { keep: true });
  const repositories = (query.data ?? (available ? null : outputs.overview))?.repositories ?? null;
  return { query, repositories };
}

/** The repository of the address, or the first. */
export const chosenOf = (repositories: readonly WorkspaceRepository[], path: string | undefined) =>
  repositories.find((one) => one.path === path) ?? repositories[0];

/** Only there when there is something to choose. */
export function RepositoryChoice({
  repositories,
  chosen,
  onChange,
}: {
  repositories: readonly WorkspaceRepository[];
  chosen: WorkspaceRepository;
  onChange: (path: string) => void;
}) {
  if (repositories.length < 2) return null;
  return (
    <Choice
      label="Repository"
      value={chosen.path}
      options={repositories.map(({ path, name }) => ({ value: path, name }))}
      onChange={onChange}
    />
  );
}
