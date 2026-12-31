import { Label as RadixLabel } from 'radix-ui';
import { createContext, type ReactNode, useContext, useId } from 'react';
import { cn } from '../lib/cn.ts';
import { withClass } from '../lib/with-class.tsx';

export const Label = withClass(
  RadixLabel.Root,
  // Dims with a disabled control placed after it, before it, or (radio items) before its wrapper.
  'text-sm leading-none font-medium select-none has-[+:disabled]:opacity-50 [:disabled+&]:opacity-50 [:disabled+*>&]:opacity-50',
  'Label',
);

interface FieldContextValue {
  id: string;
  labelId: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

interface FieldControlProps {
  id?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling' | undefined;
  'aria-required'?: boolean | 'true' | 'false' | undefined;
}

/** Adds the id and ARIA attributes of the surrounding Field to a control. Explicit props win. */
export function useFieldProps<P extends FieldControlProps>(props: P): P {
  const field = useContext(FieldContext);
  if (!field) return props;
  return {
    id: field.id,
    ...(field.describedBy && { 'aria-describedby': field.describedBy }),
    ...(field.invalid && { 'aria-invalid': true }),
    ...(field.required && { 'aria-required': true }),
    ...props,
  };
}

/** For controls made of several elements, which `label[for]` cannot name. */
export function useFieldLabelId(): string | undefined {
  return useContext(FieldContext)?.labelId;
}

export interface FieldProps {
  label: ReactNode;
  /** One control from this package; it picks up the id and ARIA attributes by itself. */
  children: ReactNode;
  hint?: ReactNode;
  /** Marks the control invalid and is announced when it appears. */
  error?: ReactNode;
  required?: boolean;
  /** `inline` puts the control before the label, for a checkbox or switch. */
  layout?: 'stacked' | 'inline';
  className?: string;
}

export function Field({
  label,
  children,
  hint,
  error,
  required = false,
  layout = 'stacked',
  className,
}: FieldProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const invalid = Boolean(error);
  const describedBy = [hint && hintId, invalid && errorId].filter(Boolean).join(' ') || undefined;
  const inline = layout === 'inline';

  const labelElement = (
    <Label id={labelId} htmlFor={id} className={cn(inline && 'pointer-coarse:py-3.5')}>
      {label}
      {required && (
        <span aria-hidden className="ml-0.5 text-destructive">
          *
        </span>
      )}
    </Label>
  );
  return (
    <FieldContext value={{ id, labelId, describedBy, invalid, required }}>
      <div className={cn('grid gap-2', className)}>
        {inline ? (
          <div className="flex items-center gap-2 pointer-coarse:gap-3">
            {children}
            {labelElement}
          </div>
        ) : (
          <>
            {labelElement}
            {children}
          </>
        )}
        {hint && (
          <p id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )}
        {invalid && (
          <p id={errorId} role="alert" className="animate-rise-in text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </FieldContext>
  );
}
