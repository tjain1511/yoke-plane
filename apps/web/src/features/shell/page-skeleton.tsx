import { Skeleton, Spinner } from '@yoke/ui';

/** For a page whose code or data is on its way. */
export function PageSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-4">
      <span className="sr-only">
        <Spinner label="Loading the page" />
      </span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
