import { ContextMenu as RadixMenu } from 'radix-ui';
import { type ComponentPropsWithoutRef, type ComponentRef, forwardRef } from 'react';
import { cn } from '../lib/cn.ts';
import { withClass } from '../lib/with-class.tsx';
import type { DropdownMenuItemProps } from './dropdown-menu.tsx';
import {
  destructiveItemClassName,
  menuItemClassName,
  menuSeparatorClassName,
  surfaceClassName,
} from './menu-styles.ts';

/**
 * The menu of a right click or a long press. Nothing shows that it is there, so what it offers is also in a
 * `DropdownMenu` with a button.
 */
export const ContextMenu = RadixMenu.Root;
export const ContextMenuTrigger = RadixMenu.Trigger;
export const ContextMenuSeparator = withClass(
  RadixMenu.Separator,
  menuSeparatorClassName,
  'ContextMenuSeparator',
);

export const ContextMenuContent = forwardRef<
  ComponentRef<typeof RadixMenu.Content>,
  ComponentPropsWithoutRef<typeof RadixMenu.Content>
>(function ContextMenuContent({ className, ...props }, ref) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        ref={ref}
        collisionPadding={8}
        className={cn(
          surfaceClassName,
          'origin-(--radix-context-menu-content-transform-origin)',
          'max-h-(--radix-context-menu-content-available-height) min-w-44 overflow-y-auto p-1',
          className,
        )}
        {...props}
      />
    </RadixMenu.Portal>
  );
});

export const ContextMenuItem = forwardRef<ComponentRef<typeof RadixMenu.Item>, DropdownMenuItemProps>(
  function ContextMenuItem({ destructive = false, className, ...props }, ref) {
    return (
      <RadixMenu.Item
        ref={ref}
        className={cn(menuItemClassName, destructive && destructiveItemClassName, className)}
        {...props}
      />
    );
  },
);
