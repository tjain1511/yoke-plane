import { Popover as RadixPopover, Tooltip as RadixTooltip } from 'radix-ui';
import {
  type ComponentPropsWithoutRef,
  type ComponentRef,
  forwardRef,
  type ReactElement,
  type ReactNode,
  useRef,
  useState,
} from 'react';
import { cn } from '../lib/cn.ts';
import { surfaceClassName } from './menu-styles.ts';

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverClose = RadixPopover.Close;

/** Has the dialog role, so give it an `aria-label` or `aria-labelledby`. */
export const PopoverContent = forwardRef<
  ComponentRef<typeof RadixPopover.Content>,
  ComponentPropsWithoutRef<typeof RadixPopover.Content> & {
    /** Where it goes instead of the page. Full screen shows nothing outside of its element. */
    container?: HTMLElement | undefined;
  }
>(function PopoverContent({ className, container, ...props }, ref) {
  return (
    <RadixPopover.Portal container={container}>
      <RadixPopover.Content
        ref={ref}
        sideOffset={4}
        collisionPadding={8}
        className={cn(
          surfaceClassName,
          'origin-(--radix-popover-content-transform-origin) w-72 max-w-[calc(100vw-1rem)] p-4 text-sm',
          className,
        )}
        {...props}
      />
    </RadixPopover.Portal>
  );
});

export interface TooltipProps {
  content: ReactNode;
  /** One focusable element. Disabled buttons do not show tooltips. */
  children: ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
  delayMs?: number;
  /** Also opens on a press, for an element that does nothing else. So a finger can open it too. */
  openOnPress?: boolean;
  /** Asked each time: whether there is something to say that cannot be seen already. */
  isNeeded?: () => boolean;
}

/** Extra help only: without `openOnPress` touch users never see it, so do not put essential information here. */
export function Tooltip({
  content,
  children,
  side = 'top',
  delayMs = 300,
  openOnPress = false,
  isNeeded = () => true,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Otherwise a press closes it.
  const pressProps: ComponentPropsWithoutRef<typeof RadixTooltip.Trigger> = openOnPress
    ? {
        onPointerDown: (event) => {
          event.preventDefault();
        },
        onClick: (event) => {
          event.preventDefault();
          setOpen(true);
        },
      }
    : {};
  return (
    <RadixTooltip.Provider delayDuration={delayMs}>
      <RadixTooltip.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next && isNeeded());
        }}
      >
        <RadixTooltip.Trigger ref={trigger} asChild {...pressProps}>
          {children}
        </RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            collisionPadding={8}
            onPointerDownOutside={(event) => {
              if (openOnPress && trigger.current?.contains(event.target as Node)) event.preventDefault();
            }}
            className="z-(--z-tooltip) max-w-64 origin-(--radix-tooltip-content-transform-origin) animate-pop-in rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground shadow-md data-[state=closed]:animate-pop-out"
          >
            {content}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
