import { Check, Minus } from 'lucide-react';
import { Checkbox as RadixCheckbox, RadioGroup as RadixRadioGroup, Switch as RadixSwitch } from 'radix-ui';
import { type ComponentPropsWithoutRef, type ComponentRef, forwardRef, type ReactNode, useId } from 'react';
import { cn } from '../lib/cn.ts';
import { Label, useFieldLabelId, useFieldProps } from './field.tsx';

const choiceClassName = [
  'touch-target relative inline-flex shrink-0 items-center justify-center border border-input bg-background shadow-xs',
  'transition-[color,background-color,border-color,scale] disabled:cursor-not-allowed disabled:opacity-50',
  'aria-invalid:border-destructive',
].join(' ');

const indicatorClassName =
  'transition-[opacity,scale] duration-(--duration-normal) ease-spring data-[state=unchecked]:scale-50 data-[state=unchecked]:opacity-0';

export type CheckboxProps = ComponentPropsWithoutRef<typeof RadixCheckbox.Root>;

/** `checked="indeterminate"` shows a dash, for "some selected". */
export const Checkbox = forwardRef<ComponentRef<typeof RadixCheckbox.Root>, CheckboxProps>(
  function Checkbox(props, ref) {
    const { className, ...rest } = useFieldProps(props);
    return (
      <RadixCheckbox.Root
        ref={ref}
        className={cn(
          choiceClassName,
          'group size-4 rounded-[4px] text-primary-foreground active:scale-90',
          'data-[state=checked]:border-primary data-[state=checked]:bg-primary',
          'data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
          className,
        )}
        {...rest}
      >
        {/* Always there, so that it comes and goes when somebody changes it, but not when the page appears. */}
        <RadixCheckbox.Indicator forceMount className={indicatorClassName}>
          <Check aria-hidden className="size-3 group-data-[state=indeterminate]:hidden" strokeWidth={3} />
          <Minus
            aria-hidden
            className="hidden size-3 group-data-[state=indeterminate]:block"
            strokeWidth={3}
          />
        </RadixCheckbox.Indicator>
      </RadixCheckbox.Root>
    );
  },
);

export type SwitchProps = ComponentPropsWithoutRef<typeof RadixSwitch.Root>;

export const Switch = forwardRef<ComponentRef<typeof RadixSwitch.Root>, SwitchProps>(
  function Switch(props, ref) {
    const { className, ...rest } = useFieldProps(props);
    return (
      <RadixSwitch.Root
        ref={ref}
        className={cn(
          choiceClassName,
          'h-5 w-9 justify-start rounded-full p-0.5',
          'data-[state=checked]:border-primary data-[state=checked]:bg-primary',
          className,
        )}
        {...rest}
      >
        <RadixSwitch.Thumb
          className={cn(
            'block size-3.5 rounded-full bg-muted-foreground shadow-xs transition-[translate,background-color] duration-(--duration-normal) ease-spring',
            'data-[state=checked]:translate-x-4 data-[state=checked]:bg-primary-foreground',
          )}
        />
      </RadixSwitch.Root>
    );
  },
);

export type RadioGroupProps = ComponentPropsWithoutRef<typeof RadixRadioGroup.Root>;

export const RadioGroup = forwardRef<ComponentRef<typeof RadixRadioGroup.Root>, RadioGroupProps>(
  function RadioGroup(props, ref) {
    const labelId = useFieldLabelId();
    const { className, ...rest } = useFieldProps(props);
    return (
      <RadixRadioGroup.Root
        ref={ref}
        {...(labelId && { 'aria-labelledby': labelId })}
        className={cn('grid gap-3 pointer-coarse:gap-0', className)}
        {...rest}
      />
    );
  },
);

export interface RadioGroupItemProps extends ComponentPropsWithoutRef<typeof RadixRadioGroup.Item> {
  label: ReactNode;
  description?: ReactNode;
}

export const RadioGroupItem = forwardRef<ComponentRef<typeof RadixRadioGroup.Item>, RadioGroupItemProps>(
  function RadioGroupItem({ label, description, className, ...props }, ref) {
    const id = useId();
    return (
      <div className="flex items-start gap-2 pointer-coarse:gap-3 pointer-coarse:py-3.5">
        <RadixRadioGroup.Item
          ref={ref}
          id={id}
          {...(description ? { 'aria-describedby': `${id}-description` } : {})}
          className={cn(
            choiceClassName,
            'size-4 rounded-full data-[state=checked]:border-primary',
            className,
          )}
          {...props}
        >
          <RadixRadioGroup.Indicator
            forceMount
            className={cn('size-2 rounded-full bg-primary', indicatorClassName)}
          />
        </RadixRadioGroup.Item>
        <div className="grid gap-1 pt-px">
          <Label htmlFor={id} className="pointer-coarse:-my-3.5 pointer-coarse:py-3.5">
            {label}
          </Label>
          {description && (
            <p id={`${id}-description`} className="text-xs text-muted-foreground">
              {description}
            </p>
          )}
        </div>
      </div>
    );
  },
);
