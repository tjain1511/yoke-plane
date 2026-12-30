import { Button, cn, type PickerOption, PickerList, Popover, PopoverContent, PopoverTrigger } from '@yoke/ui';
import type { LucideIcon } from 'lucide-react';
import { type ReactElement, type ReactNode, useRef, useState } from 'react';
import { focusComposer } from '../chat/focus.ts';
import { ChoiceButton, type ChoiceButtonProps } from '../models/choice-button.tsx';

/** Opening and closing a control at the composer. After a choice the person goes on writing. */
export function usePicking() {
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  return {
    open,
    onOpenChange: setOpen,
    /** To call when something was picked. With `stay`, more can be picked before it closes. */
    onPicked: ({ stay } = { stay: false }) => {
      picked.current = true;
      if (!stay) setOpen(false);
    },
    onInteractOutside: () => {
      // The person went somewhere else, for example to the next control.
      picked.current = false;
    },
    onCloseAutoFocus: (event: Event) => {
      if (!picked.current) return;
      picked.current = false;
      event.preventDefault();
      focusComposer();
    },
  };
}

export interface PickerPopoverProps {
  picking: ReturnType<typeof usePicking>;
  label: string;
  /** The button that opens it. */
  trigger: ReactElement;
  className?: string;
  children: ReactNode;
}

export function PickerPopover({
  picking: { open, onOpenChange, onInteractOutside, onCloseAutoFocus },
  label,
  trigger,
  className,
  children,
}: PickerPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className={cn(
          'max-h-[min(--spacing(80),var(--radix-popover-content-available-height))] overflow-y-auto p-1',
          className,
        )}
        onInteractOutside={onInteractOutside}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

export interface ChoicePickerProps extends Pick<
  ChoiceButtonProps,
  'label' | 'icon' | 'value' | 'fullValue' | 'hint' | 'chevron' | 'invalid' | 'className'
> {
  options: readonly PickerOption[];
  selected: string | null;
  onSelect: (value: string) => void;
  /** Below the list, for example to add an entry. */
  action?: ActionRowProps;
}

/** A small control below the composer with one list. */
export function ChoicePicker({ options, selected, onSelect, action, ...button }: ChoicePickerProps) {
  const picking = usePicking();
  return (
    <PickerPopover
      picking={picking}
      label={button.label}
      trigger={<ChoiceButton {...button} />}
      className="grid w-80 gap-1"
    >
      <PickerList
        label={button.label}
        options={options}
        value={selected}
        onSelect={(value) => {
          picking.onPicked();
          onSelect(value);
          // Not only when the list is gone: what is typed while it fades out belongs to the message.
          focusComposer();
        }}
      />
      {action && (
        <ActionRow
          {...action}
          onSelect={() => {
            picking.onPicked();
            action.onSelect();
          }}
        />
      )}
    </PickerPopover>
  );
}

export interface ActionRowProps {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
}

export function ActionRow({ label, icon: Icon, onSelect }: ActionRowProps) {
  return (
    <div className="border-t border-border pt-1">
      <Button variant="ghost" size="sm" className="w-full justify-start px-2" onClick={onSelect}>
        <Icon aria-hidden />
        {label}
      </Button>
    </div>
  );
}
