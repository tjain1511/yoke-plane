import { Skeleton } from '@yoke/ui';
import { LoadingRows } from './parts.tsx';

/** Where the workspace will be. On a small screen it comes from the edge, with its shapes in it. */
export const WorkspaceSkeleton = () => (
  <div className="flex w-1/2 shrink-0 flex-col border-l border-border max-lg:hidden">
    <div className="border-b border-border px-3 py-2">
      <Skeleton className="h-9 w-72" />
    </div>
    <LoadingRows label="Opening the workspace" />
  </div>
);
