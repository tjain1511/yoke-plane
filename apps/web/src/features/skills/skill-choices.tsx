import type { SkillScope } from '@yoke/contracts';
import { Badge, Checkbox, Label } from '@yoke/ui';
import { type ReactNode, useId } from 'react';
import { SCOPE_NAMES } from './skills.ts';

export interface SkillChoice {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  disabled: boolean;
  /** What else has to be known about it. */
  more?: ReactNode;
}

export interface SkillChoicesProps {
  choices: SkillChoice[];
  selected: readonly string[];
  /** While a change is on its way. */
  busy?: boolean;
  label?: string;
  onChange: (selected: string[]) => void;
}

/** What is disabled cannot be chosen, but what is chosen can always be taken away. */
export function SkillChoices({
  choices,
  selected,
  busy = false,
  label = 'Skills',
  onChange,
}: SkillChoicesProps) {
  const listId = useId();
  return (
    <ul aria-label={label} className="grid gap-3">
      {choices.map(({ id, name, description, scope, disabled, more }) => {
        const checked = selected.includes(id);
        const inputId = `${listId}-${id}`;
        const hintId = `${inputId}-hint`;
        return (
          <li key={id} className="flex items-start gap-2">
            <Checkbox
              id={inputId}
              aria-describedby={hintId}
              checked={checked}
              // Not `disabled` while busy: that would take the focus away.
              aria-disabled={busy}
              disabled={disabled && !checked}
              onCheckedChange={(next) => {
                if (busy) return;
                onChange(next === true ? [...selected, id] : selected.filter((other) => other !== id));
              }}
            />
            <div className="grid min-w-0 flex-1 gap-1 pt-px">
              <Label htmlFor={inputId} className="font-mono wrap-anywhere">
                {name}
              </Label>
              <p id={hintId} className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
                {SCOPE_NAMES[scope]}
                {disabled ? ', disabled' : ''}. {description}
              </p>
              {more}
            </div>
            {disabled && checked && <Badge variant="warning">Not usable</Badge>}
          </li>
        );
      })}
    </ul>
  );
}
