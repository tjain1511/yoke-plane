import { Check, ChevronDown } from 'lucide-react';
import { Select as RadixSelect } from 'radix-ui';
import { type ComponentPropsWithoutRef, type ComponentRef, forwardRef, type ReactNode, useId } from 'react';
import { cn } from '../lib/cn.ts';
import { withClass } from '../lib/with-class.tsx';
import { useFieldProps } from './field.tsx';
import { controlClassName } from './input.tsx';
import {
  menuItemClassName,
  menuLabelClassName,
  menuSeparatorClassName,
  surfaceClassName,
} from './menu-styles.ts';

export const Select = RadixSelect.Root;
export const SelectGroup = RadixSelect.Group;
export const SelectValue = RadixSelect.Value;
export const SelectLabel = withClass(RadixSelect.Label, menuLabelClassName, 'SelectLabel');
export const SelectSeparator = withClass(RadixSelect.Separator, menuSeparatorClassName, 'SelectSeparator');

export type SelectTriggerProps = ComponentPropsWithoutRef<typeof RadixSelect.Trigger>;

/** Inside a Field this is the labelled control. */
export const SelectTrigger = forwardRef<ComponentRef<typeof RadixSelect.Trigger>, SelectTriggerProps>(
  function SelectTrigger(props, ref) {
    const { className, children, ...rest } = useFieldProps(props);
    return (
      <RadixSelect.Trigger
        ref={ref}
        className={cn(
          controlClassName,
          'flex h-9 items-center justify-between gap-2 whitespace-nowrap pointer-coarse:h-11',
          'data-placeholder:text-muted-foreground [&>span]:truncate',
          className,
        )}
        {...rest}
      >
        {children}
        <RadixSelect.Icon asChild>
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform in-data-[state=open]:rotate-180"
          />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
    );
  },
);

export const SelectContent = forwardRef<
  ComponentRef<typeof RadixSelect.Content>,
  ComponentPropsWithoutRef<typeof RadixSelect.Content>
>(function SelectContent({ className, children, ...props }, ref) {
  return (
    <RadixSelect.Portal>
      <RadixSelect.Content
        ref={ref}
        position="popper"
        sideOffset={4}
        className={cn(
          surfaceClassName,
          'origin-(--radix-select-content-transform-origin)',
          'max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden',
          className,
        )}
        {...props}
      >
        <RadixSelect.Viewport className="p-1">{children}</RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  );
});

export interface SelectItemProps extends ComponentPropsWithoutRef<typeof RadixSelect.Item> {
  /** Below the text, in the list only. It wraps, so limit the width of the SelectContent. */
  description?: ReactNode;
}

export const SelectItem = forwardRef<ComponentRef<typeof RadixSelect.Item>, SelectItemProps>(
  function SelectItem({ className, children, description, ...props }, ref) {
    const id = useId();
    return (
      <RadixSelect.Item
        ref={ref}
        // Without a label of its own, the name is what is in the item and not hidden: the text.
        {...(description && { 'aria-describedby': id, 'aria-labelledby': undefined })}
        className={cn(menuItemClassName, 'pr-8', className)}
        {...props}
      >
        {description ? (
          <span className="grid min-w-0 gap-0.5">
            <RadixSelect.ItemText>{children}</RadixSelect.ItemText>
            {/* Read as the description only, not as a part of the name too. */}
            <span id={id} aria-hidden className="text-xs text-muted-foreground first-letter:uppercase">
              {description}
            </span>
          </span>
        ) : (
          <RadixSelect.ItemText>{children}</RadixSelect.ItemText>
        )}
        <RadixSelect.ItemIndicator className="absolute right-2">
          <Check aria-hidden />
        </RadixSelect.ItemIndicator>
      </RadixSelect.Item>
    );
  },
);
