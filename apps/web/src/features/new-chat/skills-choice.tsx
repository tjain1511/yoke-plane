import { Link } from '@tanstack/react-router';
import { Popover, PopoverContent, PopoverTrigger, Skeleton } from '@yoke/ui';
import { BookOpenText } from 'lucide-react';
import { useSkills } from '../../api/skills-queries.ts';
import { ChoiceButton } from '../models/choice-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SkillChoices } from '../skills/skill-choices.tsx';
import { defaultSkills, fitsProject } from '../skills/skills.ts';
import { Section } from './section.tsx';

export interface SkillsChoiceProps {
  projectId: string | undefined;
  /** Null: nobody has chosen, so the session gets those that are on by default. */
  selected: string[] | null;
  onChange: (selected: string[]) => void;
  /** The choice was refused. */
  invalid: boolean;
  className?: string;
}

const countOf = (count: number) =>
  count === 0 ? 'No skills' : `${String(count)} ${count === 1 ? 'skill' : 'skills'}`;

/** What the agent knows how to do. Optional, so a session can start while they are loading. */
export function SkillsChoice({ projectId, selected, onChange, invalid, className }: SkillsChoiceProps) {
  const { slug, access } = useOrg();
  const skills = useSkills(slug, { enabled: access.useSkills });
  if (!access.useSkills) return null;
  const items = (skills.data?.items ?? []).filter((skill) => fitsProject(skill, projectId));
  const chosen = selected ?? defaultSkills(items, projectId);
  const names = items.filter(({ id }) => chosen.includes(id)).map(({ name }) => name);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ChoiceButton
          label="Skills"
          value={countOf(chosen.length)}
          hint={
            names.length === 0 ? 'Instructions that the agent opens when it needs them' : names.join(', ')
          }
          icon={BookOpenText}
          invalid={invalid}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Skills"
        className="max-h-[min(--spacing(80),var(--radix-popover-content-available-height))] w-96 overflow-y-auto"
      >
        <Section
          title="Skills"
          hint="Instructions that the agent opens when it needs them. You can change it during the session."
        >
          {skills.isPending ? (
            <div role="status">
              <span className="sr-only">Loading the skills</span>
              <Skeleton className="w-1/2" />
            </div>
          ) : !skills.data ? (
            <p className="text-muted-foreground">
              The skills could not be loaded. The session starts with those that are on by default.
            </p>
          ) : items.length === 0 ? (
            <p className="text-muted-foreground">
              There are none yet.{' '}
              <Link
                to="/o/$orgSlug/settings/skills/new"
                params={{ orgSlug: slug }}
                className="rounded-sm text-foreground underline underline-offset-4"
              >
                Add a skill
              </Link>
            </p>
          ) : (
            <SkillChoices
              choices={items.map(({ status, ...skill }) => ({ ...skill, disabled: status === 'disabled' }))}
              selected={chosen}
              onChange={onChange}
            />
          )}
        </Section>
      </PopoverContent>
    </Popover>
  );
}
