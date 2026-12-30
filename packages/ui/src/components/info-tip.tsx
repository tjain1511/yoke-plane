import { Tooltip as RadixTooltip } from 'radix-ui';
import { type ReactNode, useState } from 'react';
import { cn } from '../lib/cn.ts';
import { surfaceClassName } from './menu-styles.ts';

export interface InfoTipProps {
  /** The text that has more behind it. */
  children: ReactNode;
  /** Facts, nothing to click. A screen reader hears them as the description of the text. */
  content: ReactNode;
  className?: string;
}

/**
 * Text with details that show under a pointer, with the focus of the keyboard, and, unlike those of a
 * `Tooltip`, also after a tap.
 */
export function InfoTip({ children, content, className }: InfoTipProps) {
  const [open, setOpen] = useState(false);
  return (
    <RadixTooltip.Provider delayDuration={200}>
      <RadixTooltip.Root open={open} onOpenChange={setOpen}>
        <RadixTooltip.Trigger
          type="button"
          className={cn('touch-target relative rounded-sm text-left', className)}
          onClick={(event) => {
            // It would close here. The press before has closed it already, so this opens it again.
            event.preventDefault();
            setOpen(true);
          }}
        >
          {children}
        </RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            className={cn(
              surfaceClassName,
              'z-(--z-tooltip) w-64 max-w-[calc(100vw-1rem)] origin-(--radix-tooltip-content-transform-origin) p-3 text-xs',
            )}
          >
            {content}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
