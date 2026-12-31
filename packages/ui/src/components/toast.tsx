import { X } from 'lucide-react';
import { Toast as RadixToast } from 'radix-ui';
import { useSyncExternalStore } from 'react';
import { cn } from '../lib/cn.ts';
import { useGlide } from '../lib/use-glide.ts';
import { Button, IconButton } from './button.tsx';
import { FEEDBACK_ICONS, type FeedbackVariant } from './feedback.tsx';

export interface ToastOptions {
  title: string;
  description?: string;
  variant?: FeedbackVariant;
  /** `label` is the button; `hint` tells screen reader users another way to do it. */
  action?: { label: string; hint: string; onSelect: () => void };
  /** Defaults to 5 seconds. Use `Infinity` to keep it until dismissed. */
  durationMs?: number;
}

interface ToastEntry extends ToastOptions {
  id: number;
  open: boolean;
}

const MAX_VISIBLE = 3;
/** Longer than the exit animation, after which the entry can go. */
const REMOVE_DELAY_MS = 300;

let entries: readonly ToastEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: readonly ToastEntry[]) {
  entries = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissToast(id: number) {
  update(entries.map((entry) => (entry.id === id ? { ...entry, open: false } : entry)));
  setTimeout(() => {
    update(entries.filter((entry) => entry.id !== id));
  }, REMOVE_DELAY_MS);
}

/** Shows a short message from anywhere, including outside React. Needs one `<Toaster />` in the app. */
export function toast(options: ToastOptions): number {
  const id = nextId++;
  update([...entries, { ...options, id, open: true }].slice(-MAX_VISIBLE));
  return id;
}

/** Press F8 to move focus to the messages. */
export function Toaster() {
  const visible = useSyncExternalStore(subscribe, () => entries);
  // Those below come up when one has gone.
  const glide = useGlide();
  return (
    <RadixToast.Provider label="Notification" swipeDirection="right">
      {visible.map(({ id, open, title, description, variant = 'info', action, durationMs = 5000 }) => {
        const Icon = FEEDBACK_ICONS[variant];
        return (
          <RadixToast.Root
            key={id}
            open={open}
            duration={durationMs}
            type={variant === 'destructive' ? 'foreground' : 'background'}
            onOpenChange={(isOpen) => {
              if (!isOpen) dismissToast(id);
            }}
            className={cn(
              'flex items-start gap-3 rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg',
              'data-[state=closed]:animate-fade-out data-[state=open]:animate-slide-in-right max-sm:data-[state=open]:animate-slide-in-top',
              // Follows the finger, goes back when it was not far enough, and else leaves that way.
              'data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x) data-[swipe=cancel]:translate-x-0',
              'data-[swipe=cancel]:transition-[translate] data-[swipe=end]:animate-slide-out-right',
            )}
          >
            <Icon
              aria-hidden
              className={cn('mt-0.5 size-4 shrink-0', {
                'text-info': variant === 'info',
                'text-success': variant === 'success',
                'text-warning': variant === 'warning',
                'text-destructive': variant === 'destructive',
              })}
            />
            <div className="grid min-w-0 flex-1 gap-1">
              <RadixToast.Title className="font-medium">{title}</RadixToast.Title>
              {description && (
                <RadixToast.Description className="text-muted-foreground">
                  {description}
                </RadixToast.Description>
              )}
              {action && (
                <RadixToast.Action asChild altText={action.hint}>
                  <Button variant="outline" size="sm" className="mt-2 w-fit" onClick={action.onSelect}>
                    {action.label}
                  </Button>
                </RadixToast.Action>
              )}
            </div>
            <RadixToast.Close asChild>
              <IconButton label="Dismiss" className="-mt-1 -mr-1 size-7">
                <X aria-hidden />
              </IconButton>
            </RadixToast.Close>
          </RadixToast.Root>
        );
      })}
      <RadixToast.Viewport
        ref={glide}
        className="fixed top-[calc(--spacing(14)+env(safe-area-inset-top))] right-0 z-(--z-toast) flex w-96 max-w-full flex-col gap-2 p-4 max-sm:w-full max-sm:p-3"
      />
    </RadixToast.Provider>
  );
}
