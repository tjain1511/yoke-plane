import { NavigationButton, Skeleton } from '@yoke/ui';

/** Where the header of a session will be, as high as it. */
export function HeaderSkeleton() {
  return (
    <div className="shrink-0 border-b border-border px-gutter py-2.5 max-md:px-2 max-md:pt-[calc(--spacing(2)+env(safe-area-inset-top))] max-md:pb-2">
      <div className="flex min-h-8 items-center gap-2 max-md:min-h-10">
        {/* The way to the other pages is there at once. */}
        <NavigationButton />
        <Skeleton className="h-5 w-48 max-w-1/2 lg:ml-8" />
      </div>
    </div>
  );
}

/** A conversation on its way: its shapes stand where a question, an answer and the composer will be. */
export function ConversationSkeleton({ label }: { label: string }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col">
      <span className="sr-only">{label}</span>
      <div
        aria-hidden
        className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-6 overflow-hidden px-gutter py-6"
      >
        <Skeleton className="h-10 w-3/5 shrink-0 self-end rounded-2xl rounded-br-md" />
        <div className="grid gap-3">
          <Skeleton className="w-11/12" />
          <Skeleton className="w-4/5" />
          <Skeleton className="w-2/5" />
        </div>
        <Skeleton className="h-10 w-2/5 shrink-0 self-end rounded-2xl rounded-br-md" />
        <div className="grid gap-3">
          <Skeleton className="w-4/5" />
          <Skeleton className="w-1/2" />
        </div>
      </div>
      <div
        aria-hidden
        className="mx-auto w-full max-w-3xl shrink-0 px-gutter pb-[max(--spacing(4),env(safe-area-inset-bottom))] max-md:px-3 max-md:pb-[max(--spacing(3),env(safe-area-inset-bottom))]"
      >
        <Skeleton className="h-24 rounded-2xl" />
      </div>
    </div>
  );
}
