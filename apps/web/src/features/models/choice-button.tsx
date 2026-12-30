import { Button, type ButtonProps, cn, Tooltip } from '@yoke/ui';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { forwardRef, type ReactNode } from 'react';

export interface ChoiceButtonProps extends Omit<ButtonProps, 'value'> {
  /** What is chosen here. */
  label: string;
  value: string;
  /** Said before the value. The first to give way where there is little room. */
  lead?: string;
  /** Said after the value, more quietly. Null where such a thing exists and is not known. */
  trail?: string | null;
  icon: LucideIcon;
  /** What a screen reader hears instead of the lead, the value and the trail. Has to contain them. */
  fullValue?: string;
  /** Shown while the pointer or the focus is on it. */
  hint?: ReactNode;
  /** Whether it looks like a list of choices. */
  chevron?: boolean;
  /** The choice was refused. */
  invalid?: boolean;
}

export const choiceButtonClassName = (invalid: boolean) =>
  cn(
    'min-w-0 shrink gap-1.5 px-2 text-muted-foreground pointer-coarse:text-xs',
    invalid && 'text-destructive hover:text-destructive',
  );

/** A small control at the composer that shows a choice and opens the others. */
export const ChoiceButton = forwardRef<HTMLButtonElement, ChoiceButtonProps>(function ChoiceButton(
  {
    label,
    value,
    lead,
    trail,
    fullValue = lead === undefined ? value : `${lead} · ${value}`,
    hint,
    icon: Icon,
    chevron = true,
    invalid = false,
    className,
    ...props
  },
  ref,
) {
  const name = `${label}: ${fullValue}`;
  /** The name then says in words what the look of the parts says to those who see them. */
  const inWords = trail !== undefined;
  const button = (
    <Button
      ref={ref}
      variant="ghost"
      size="sm"
      {...(!inWords && { 'aria-label': name })}
      {...(invalid && { 'data-invalid': '' })}
      className={cn(choiceButtonClassName(invalid), className)}
      {...props}
    >
      <Icon aria-hidden />
      {inWords && <span className="sr-only">{name}</span>}
      <span className="contents" aria-hidden={inWords}>
        {lead !== undefined && (
          // The space is not seen; it keeps the words of the text apart.
          <>
            <span className="min-w-8 shrink-[99] truncate">{lead}</span>{' '}
          </>
        )}
        <span
          className={cn(
            'truncate',
            lead !== undefined && '-ml-0.5',
            trail !== undefined && !invalid && 'text-foreground',
          )}
        >
          {lead === undefined ? value : `· ${value}`}
        </span>
        {trail && (
          <>
            {' '}
            <span className={cn('shrink-0 font-normal', !invalid && 'text-muted-foreground')}>{trail}</span>
          </>
        )}
      </span>
      {/* On a phone, the words need the room more. */}
      {chevron && <ChevronDown aria-hidden className="@max-sm:hidden" />}
    </Button>
  );
  return hint === undefined ? (
    button
  ) : (
    <Tooltip side="bottom" content={hint}>
      {button}
    </Tooltip>
  );
});
