import { useIsFetching, useIsMutating } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { ProgressLine } from '@yoke/ui';
import { CloudOff } from 'lucide-react';
import { useOnline } from '../../lib/use-online.ts';

/** The line at the upper edge while a page, its data or a change is on its way. Refreshes do not count. */
export function PageProgress() {
  const isOnTheWay = useRouterState({ select: ({ status }) => status === 'pending' });
  const loading = useIsFetching({ predicate: ({ state }) => state.status === 'pending' });
  const changing = useIsMutating();
  return <ProgressLine active={isOnTheWay || loading + changing > 0} />;
}

/** Lies over the page, so that nothing moves when a train goes through a tunnel. */
export function OfflineNote() {
  const online = useOnline();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[calc(--spacing(2)+env(safe-area-inset-top))] z-(--z-toast) flex justify-center px-gutter"
    >
      {!online && (
        <p className="inline-flex animate-slide-in-top items-center gap-2 rounded-full border border-border bg-popover px-4 py-2 text-xs font-medium text-popover-foreground shadow-md">
          <CloudOff aria-hidden className="size-4 shrink-0 text-warning" />
          You are offline. What you see may be out of date.
        </p>
      )}
    </div>
  );
}
