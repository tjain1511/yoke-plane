import { Check, ChevronRight } from 'lucide-react';
import { DropdownMenu as RadixMenu } from 'radix-ui';
import { type ComponentPropsWithoutRef, type ComponentRef, forwardRef } from 'react';
import { cn } from '../lib/cn.ts';
import { withClass } from '../lib/with-class.tsx';
import {
  destructiveItemClassName,
  menuItemClassName,
  menuLabelClassName,
  menuSeparatorClassName,
  surfaceClassName,
} from './menu-styles.ts';

export const DropdownMenu = RadixMenu.Root;
export const DropdownMenuTrigger = RadixMenu.Trigger;
export const DropdownMenuGroup = RadixMenu.Group;
export const DropdownMenuRadioGroup = RadixMenu.RadioGroup;
export const DropdownMenuLabel = withClass(RadixMenu.Label, menuLabelClassName, 'DropdownMenuLabel');
export const DropdownMenuSeparator = withClass(
  RadixMenu.Separator,
  menuSeparatorClassName,
  'DropdownMenuSeparator',
);
export const DropdownMenuShortcut = withClass(
  'span',
  'ml-auto pl-4 font-mono text-xs text-muted-foreground',
  'DropdownMenuShortcut',
);

/** The button of a menu, also when its content is no longer on the page. */
const triggerOf = (content: EventTarget | null) => {
  const id = content instanceof Element ? content.getAttribute('aria-labelledby') : null;
  return id === null ? null : document.getElementById(id);
};

/** Something in full screen hides the rest of the page, so its menus have to be inside of it. */
type Container = Pick<ComponentPropsWithoutRef<typeof RadixMenu.Portal>, 'container'>;

export const DropdownMenuContent = forwardRef<
  ComponentRef<typeof RadixMenu.Content>,
  ComponentPropsWithoutRef<typeof RadixMenu.Content> & Container
>(function DropdownMenuContent({ className, onCloseAutoFocus, container, ...props }, ref) {
  return (
    <RadixMenu.Portal container={container}>
      <RadixMenu.Content
        ref={ref}
        onCloseAutoFocus={(event) => {
          // Radix gives the focus back a moment after the menu is gone. If the person has opened it again by
          // then, the focus would leave the new menu, which closes it.
          if (triggerOf(event.target)?.dataset['state'] === 'open') event.preventDefault();
          else onCloseAutoFocus?.(event);
        }}
        sideOffset={4}
        collisionPadding={8}
        className={cn(
          surfaceClassName,
          'origin-(--radix-dropdown-menu-content-transform-origin)',
          'max-h-(--radix-dropdown-menu-content-available-height) min-w-44 overflow-y-auto p-1',
          className,
        )}
        {...props}
      />
    </RadixMenu.Portal>
  );
});

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<typeof RadixMenu.Item> {
  destructive?: boolean;
}

export const DropdownMenuItem = forwardRef<ComponentRef<typeof RadixMenu.Item>, DropdownMenuItemProps>(
  function DropdownMenuItem({ destructive = false, className, ...props }, ref) {
    return (
      <RadixMenu.Item
        ref={ref}
        className={cn(menuItemClassName, destructive && destructiveItemClassName, className)}
        {...props}
      />
    );
  },
);

const checkableClassName = cn(menuItemClassName, 'pr-8');
const Indicator = () => (
  <RadixMenu.ItemIndicator className="absolute right-2">
    <Check aria-hidden />
  </RadixMenu.ItemIndicator>
);

export const DropdownMenuCheckboxItem = forwardRef<
  ComponentRef<typeof RadixMenu.CheckboxItem>,
  ComponentPropsWithoutRef<typeof RadixMenu.CheckboxItem>
>(function DropdownMenuCheckboxItem({ className, children, ...props }, ref) {
  return (
    <RadixMenu.CheckboxItem ref={ref} className={cn(checkableClassName, className)} {...props}>
      {children}
      <Indicator />
    </RadixMenu.CheckboxItem>
  );
});

export const DropdownMenuRadioItem = forwardRef<
  ComponentRef<typeof RadixMenu.RadioItem>,
  ComponentPropsWithoutRef<typeof RadixMenu.RadioItem>
>(function DropdownMenuRadioItem({ className, children, ...props }, ref) {
  return (
    <RadixMenu.RadioItem ref={ref} className={cn(checkableClassName, className)} {...props}>
      {children}
      <Indicator />
    </RadixMenu.RadioItem>
  );
});

/** One of a few short choices side by side. Without a check mark: the chosen one stands out from the track. */
export const DropdownMenuSegment = withClass(
  RadixMenu.RadioItem,
  [
    'flex grow cursor-default items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors select-none pointer-coarse:min-h-11',
    'text-muted-foreground data-highlighted:text-foreground focus-visible:-outline-offset-2',
    'data-[state=checked]:bg-thumb data-[state=checked]:font-medium data-[state=checked]:text-foreground',
    'data-[state=checked]:shadow-xs data-disabled:pointer-events-none data-disabled:opacity-50',
    '[&_svg]:size-3 [&_svg]:shrink-0',
  ].join(' '),
  'DropdownMenuSegment',
);

export const DropdownMenuSub = RadixMenu.Sub;

/** A row that opens a menu beside this one. */
export const DropdownMenuSubTrigger = forwardRef<
  ComponentRef<typeof RadixMenu.SubTrigger>,
  ComponentPropsWithoutRef<typeof RadixMenu.SubTrigger>
>(function DropdownMenuSubTrigger({ className, children, ...props }, ref) {
  return (
    <RadixMenu.SubTrigger
      ref={ref}
      className={cn(menuItemClassName, 'data-[state=open]:bg-accent', className)}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden className="ml-auto text-muted-foreground" />
    </RadixMenu.SubTrigger>
  );
});

export const DropdownMenuSubContent = forwardRef<
  ComponentRef<typeof RadixMenu.SubContent>,
  ComponentPropsWithoutRef<typeof RadixMenu.SubContent> & Container
>(function DropdownMenuSubContent({ className, container, ...props }, ref) {
  return (
    <RadixMenu.Portal container={container}>
      <RadixMenu.SubContent
        ref={ref}
        sideOffset={6}
        collisionPadding={8}
        className={cn(
          surfaceClassName,
          'origin-(--radix-dropdown-menu-content-transform-origin)',
          'max-h-(--radix-dropdown-menu-content-available-height) min-w-44 overflow-y-auto p-1',
          className,
        )}
        {...props}
      />
    </RadixMenu.Portal>
  );
});
