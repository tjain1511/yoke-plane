import type { SecretBindingView } from '@yoke/contracts';
import { Checkbox, cn } from '@yoke/ui';
import { type ReactNode, useId } from 'react';
import { useNow } from '../../lib/use-now.ts';
import { Delivered } from './binding-list.tsx';
import { bindingProblem, deliveryText, mayLeaveOut, signInEnd } from './secrets.ts';

/** Bindings to choose from. What is turned off cannot be chosen, only taken away. */
export function SecretChoices({
  label,
  bindings,
  selected,
  busy = false,
  byDefault = false,
  actionFor,
  onChange,
  className,
}: {
  label: string;
  bindings: SecretBindingView[];
  selected: readonly string[];
  /** While a change is on its way. */
  busy?: boolean;
  /** They are given unless somebody leaves them out, which is not possible for all. */
  byDefault?: boolean;
  /** What can be done about one that does not work. */
  actionFor?: (binding: SecretBindingView) => ReactNode;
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
          byDefault={byDefault}
          action={actionFor?.(binding)}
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
  byDefault,
  action,
  onCheckedChange,
}: {
  binding: SecretBindingView;
  checked: boolean;
  busy: boolean;
  byDefault: boolean;
  action: ReactNode;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  const now = useNow();
  const { source } = binding;
  const isOff = source.problem?.code === 'disabled' || source.problem?.code === 'not_allowed';
  const needed = byDefault && !mayLeaveOut(binding);
  const state = bindingProblem(binding) ?? signInEnd(source.signIn, now)?.text;
  return (
    <li className="flex items-start gap-2">
      <Checkbox
        id={id}
        aria-label={`${deliveryText(binding.delivery)} from ${binding.source.name}`}
        aria-describedby={`${id}-hint`}
        checked={checked}
        // Not `disabled` while busy: that would take the focus away.
        aria-disabled={busy}
        disabled={needed || (!byDefault && isOff && !checked)}
        onCheckedChange={(next) => {
          if (!busy) onCheckedChange(next === true);
        }}
      />
      <div className="grid min-w-0 gap-1">
        <label htmlFor={id} className="grid min-w-0 gap-1 text-sm">
          <Delivered delivery={binding.delivery} />
          <span id={`${id}-hint`} className="text-xs text-muted-foreground wrap-anywhere">
            From {source.name}
            {needed && ', needed by every session here'}
            {state !== undefined && (
              <>
                {', '}
                <span className={cn(source.problem && 'text-warning')}>{state}</span>
              </>
            )}
          </span>
        </label>
        {action != null && source.problem && <span className="text-xs text-muted-foreground">{action}</span>}
      </div>
    </li>
  );
}
