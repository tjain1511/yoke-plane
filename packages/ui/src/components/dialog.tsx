import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';
import { AlertDialog as RadixAlertDialog, Dialog as RadixDialog } from 'radix-ui';
import { useComposedRefs } from 'radix-ui/internal';
import { type ComponentPropsWithoutRef, type ComponentRef, forwardRef } from 'react';
import { useAfterimage } from '../lib/afterimage.ts';
import { cn } from '../lib/cn.ts';
import { InDialogContext } from '../lib/in-dialog.ts';
import { TYPE } from '../lib/type.ts';
import { useFocusBack } from '../lib/focus-back.ts';
import { SHEET_CLOSE, useSheetDrag } from '../lib/sheet-drag.ts';
import { withClass } from '../lib/with-class.tsx';
import { Button, type ButtonProps, IconButton } from './button.tsx';

const overlayClassName =
  'fixed inset-0 z-(--z-overlay) bg-overlay data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out';
/** In the middle of the page. On a phone a sheet at its bottom, where the thumb is, as wide as the screen. */
const panelClassName = [
  'fixed z-(--z-overlay) grid gap-5 overflow-y-auto border-border bg-popover text-popover-foreground shadow-lg',
  'max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[92dvh] max-sm:rounded-t-2xl max-sm:border-t max-sm:p-4 max-sm:pt-5',
  'max-sm:pb-[max(--spacing(4),env(safe-area-inset-bottom))] max-sm:scroll-pb-20 max-sm:overscroll-contain',
  'max-sm:data-[state=open]:animate-slide-in-bottom max-sm:data-[state=closed]:animate-slide-out-bottom',
  'sm:top-1/2 sm:left-1/2 sm:max-h-[85dvh] sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2',
  'sm:rounded-xl sm:border sm:p-6',
  'sm:data-[state=open]:animate-dialog-in sm:data-[state=closed]:animate-dialog-out',
].join(' ');
/** What a finger takes hold of. The whole sheet follows it, so this only says that it can. */
const gripClassName = [
  'max-sm:before:absolute max-sm:before:top-2 max-sm:before:left-1/2 max-sm:before:h-1 max-sm:before:w-9',
  "max-sm:before:-translate-x-1/2 max-sm:before:rounded-full max-sm:before:bg-input/60 max-sm:before:content-['']",
].join(' ');
const headerClassName = 'grid gap-1.5 pr-8 pointer-coarse:pr-10';
/** On a phone the buttons share a line, or have one each when their words need it. */
const footerClassName = 'flex gap-2 max-sm:flex-wrap-reverse max-sm:*:grow max-sm:*:basis-32 sm:justify-end';
const descriptionClassName = 'text-sm text-muted-foreground';

function CloseButton({ className }: { className?: string }) {
  return (
    <RadixDialog.Close asChild>
      <IconButton
        label="Close"
        {...{ [SHEET_CLOSE]: '' }}
        className={cn('absolute top-3 right-3 size-8 pointer-coarse:top-2 pointer-coarse:right-2', className)}
      >
        <X aria-hidden />
      </IconButton>
    </RadixDialog.Close>
  );
}

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;
export const DialogHeader = withClass('div', headerClassName, 'DialogHeader');
export const DialogFooter = withClass(
  'div',
  [
    footerClassName,
    // Stays in sight below a long form, as far down as the sheet goes.
    'max-sm:sticky max-sm:bottom-0 max-sm:z-1 max-sm:-mx-4 max-sm:border-t max-sm:border-border max-sm:bg-popover',
    'max-sm:-mb-[max(--spacing(4),env(safe-area-inset-bottom))] max-sm:px-4 max-sm:pt-3',
    'max-sm:pb-[max(--spacing(4),env(safe-area-inset-bottom))]',
  ].join(' '),
  'DialogFooter',
);
export const DialogTitle = withClass(RadixDialog.Title, TYPE.dialog, 'DialogTitle');
export const DialogDescription = withClass(
  RadixDialog.Description,
  descriptionClassName,
  'DialogDescription',
);

function Overlay({ of: Element }: { of: typeof RadixDialog.Overlay }) {
  return <Element ref={useAfterimage()} data-overlay="" className={overlayClassName} />;
}

/** Needs a DialogTitle, and a DialogDescription or `aria-describedby={undefined}`. */
export const DialogContent = forwardRef<
  ComponentRef<typeof RadixDialog.Content>,
  ComponentPropsWithoutRef<typeof RadixDialog.Content> & {
    /** Something in full screen hides the rest of the page, so its dialogs have to be inside of it. */
    container?: HTMLElement | null | undefined;
  }
>(function DialogContent(
  { className, children, onOpenAutoFocus, onCloseAutoFocus, container, ...props },
  ref,
) {
  const focus = useFocusBack(onOpenAutoFocus, onCloseAutoFocus);
  const element = useComposedRefs(ref, useAfterimage(), useSheetDrag({ phone: 'bottom', wide: null }));
  return (
    <RadixDialog.Portal container={container}>
      <Overlay of={RadixDialog.Overlay} />
      <RadixDialog.Content
        ref={element}
        className={cn(panelClassName, gripClassName, className)}
        {...focus}
        {...props}
      >
        <InDialogContext value>{children}</InDialogContext>
        <CloseButton />
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
});

export const AlertDialog = RadixAlertDialog.Root;
export const AlertDialogTrigger = RadixAlertDialog.Trigger;
export const AlertDialogHeader = withClass('div', 'grid gap-1.5', 'AlertDialogHeader');
export const AlertDialogFooter = withClass('div', footerClassName, 'AlertDialogFooter');
export const AlertDialogTitle = withClass(RadixAlertDialog.Title, TYPE.dialog, 'AlertDialogTitle');
export const AlertDialogDescription = withClass(
  RadixAlertDialog.Description,
  descriptionClassName,
  'AlertDialogDescription',
);

/** Cannot be dismissed by clicking outside. Focus starts on the cancel button. */
export const AlertDialogContent = forwardRef<
  ComponentRef<typeof RadixAlertDialog.Content>,
  ComponentPropsWithoutRef<typeof RadixAlertDialog.Content>
>(function AlertDialogContent({ className, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) {
  const focus = useFocusBack(onOpenAutoFocus, onCloseAutoFocus);
  const element = useComposedRefs(ref, useAfterimage());
  return (
    <RadixAlertDialog.Portal>
      <Overlay of={RadixAlertDialog.Overlay} />
      <RadixAlertDialog.Content
        ref={element}
        className={cn(panelClassName, className)}
        {...focus}
        {...props}
      />
    </RadixAlertDialog.Portal>
  );
});

export const AlertDialogCancel = forwardRef<HTMLButtonElement, ButtonProps>(
  function AlertDialogCancel(props, ref) {
    return (
      <RadixAlertDialog.Cancel asChild>
        <Button ref={ref} variant="outline" {...props} />
      </RadixAlertDialog.Cancel>
    );
  },
);

/** Closes the dialog. To stay open while work runs, call `event.preventDefault()` and set `loading`. */
export const AlertDialogAction = forwardRef<HTMLButtonElement, ButtonProps>(
  function AlertDialogAction(props, ref) {
    return (
      <RadixAlertDialog.Action asChild>
        <Button ref={ref} variant="destructive" {...props} />
      </RadixAlertDialog.Action>
    );
  },
);

const sheetVariants = cva(
  'fixed inset-y-0 z-(--z-overlay) flex w-72 max-w-[88vw] flex-col bg-popover pt-safe-top pb-safe-bottom text-popover-foreground shadow-lg',
  {
    variants: {
      side: {
        left: 'left-0 border-r border-border data-[state=open]:animate-slide-in-left data-[state=closed]:animate-slide-out-left',
        right:
          'right-0 border-l border-border data-[state=open]:animate-slide-in-right data-[state=closed]:animate-slide-out-right',
      },
    },
    defaultVariants: { side: 'right' },
  },
);

/** After the side, whose animations it replaces on a phone. */
const FROM_BELOW =
  'max-sm:border-x-0 max-sm:data-[state=closed]:animate-slide-out-bottom max-sm:data-[state=open]:animate-slide-in-bottom';

/** A dialog attached to a screen edge. */
export const Sheet = RadixDialog.Root;
export const SheetTrigger = RadixDialog.Trigger;
export const SheetClose = RadixDialog.Close;
export const SheetHeader = withClass('div', 'grid gap-1.5 p-5 pr-12', 'SheetHeader');
export const SheetTitle = withClass(RadixDialog.Title, TYPE.dialog, 'SheetTitle');
export const SheetDescription = withClass(RadixDialog.Description, descriptionClassName, 'SheetDescription');

export interface SheetContentProps
  extends ComponentPropsWithoutRef<typeof RadixDialog.Content>, VariantProps<typeof sheetVariants> {
  /** For one that fills a phone: there it comes from below and leaves that way, under a finger too. */
  fromBelowOnPhone?: boolean;
}

export const SheetContent = forwardRef<ComponentRef<typeof RadixDialog.Content>, SheetContentProps>(
  function SheetContent(
    { side, fromBelowOnPhone = false, className, children, onOpenAutoFocus, onCloseAutoFocus, ...props },
    ref,
  ) {
    const wide = side ?? 'right';
    const phone = fromBelowOnPhone ? 'bottom' : wide;
    const focus = useFocusBack(onOpenAutoFocus, onCloseAutoFocus);
    const element = useComposedRefs(ref, useAfterimage(), useSheetDrag({ phone, wide }));
    return (
      <RadixDialog.Portal>
        <Overlay of={RadixDialog.Overlay} />
        <RadixDialog.Content
          ref={element}
          className={cn(sheetVariants({ side }), fromBelowOnPhone && FROM_BELOW, className)}
          {...focus}
          {...props}
        >
          {children}
          {/* A sheet reaches under the status bar of a phone. */}
          <CloseButton className="mt-safe-top" />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    );
  },
);
