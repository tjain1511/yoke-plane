import type { SecretBindingView } from '@yoke/contracts';
import { Checkbox, cn } from '@yoke/ui';
import { useId } from 'react';
import { Delivered } from './binding-list.tsx';
import { bindingProblem, deliveryText } from './secrets.ts';

/** Optional bindings to choose from. What cannot be used cannot be chosen, only taken away. */
export function SecretChoices({
  label,
  bindings,
  selected,
  busy = false,
  onChange,
  className,
}: {
  label: string;
  bindings: SecretBindingView[];
  selected: readonly string[];
  /** While a change is on its way. */
  busy?: boolean;
  onChange: (selected: string[]) => void;
  className?: string;
}) {
  return (
    <ul aria-label={label} className={cn('grid gap-3', className)}>
      {bindings.map((binding) => (
        <Choice
          key={binding.id}
          binding={binding}
          checked={selected.includes(binding.id)}
          busy={busy}
          onCheckedChange={(checked) => {
            onChange(checked ? [...selected, binding.id] : selected.filter((id) => id !== binding.id));
          }}
        />
      ))}
    </ul>
  );
}

function Choice({
  binding,
  checked,
  busy,
  onCheckedChange,
}: {
  binding: SecretBindingView;
  checked: boolean;
  busy: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  const problem = bindingProblem(binding);
  return (
    <li className="flex items-start gap-2">
      <Checkbox
        id={id}
        aria-label={`${deliveryText(binding.delivery)} from ${binding.source.name}`}
        aria-describedby={`${id}-hint`}
        checked={checked}
        // Not `disabled` while busy: that would take the focus away.
        aria-disabled={busy}
        disabled={problem !== null && !checked}
        onCheckedChange={(next) => {
          if (!busy) onCheckedChange(next === true);
        }}
      />
      <label htmlFor={id} className="grid min-w-0 gap-1 text-sm">
        <Delivered delivery={binding.delivery} />
        <span id={`${id}-hint`} className="text-xs text-muted-foreground wrap-anywhere">
          From {binding.source.name}
          {problem && `, ${problem}`}
        </span>
      </label>
    </li>
  );
}
