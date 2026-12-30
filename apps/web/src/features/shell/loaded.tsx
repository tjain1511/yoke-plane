import type { UseQueryResult } from '@tanstack/react-query';
import { ErrorState, type HeadingLevel } from '@yoke/ui';
import type { ReactNode } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { PageSkeleton } from './page-skeleton.tsx';

export interface LoadedProps<T> {
  query: UseQueryResult<T>;
  /** For example "The accounts could not be loaded". */
  failure: string;
  children: (data: T) => ReactNode;
  headingAs?: HeadingLevel;
}

/** What a query found, or that it is on its way, or how to try again. */
export function Loaded<T>({ query, failure, children, headingAs = 'h2' }: LoadedProps<T>) {
  if (query.isPending) return <PageSkeleton />;
  // A failed refresh keeps what is on screen.
  if (query.data !== undefined) return children(query.data);
  return (
    <ErrorState
      headingAs={headingAs}
      title={failure}
      message={errorMessage(query.error)}
      retrying={query.isFetching}
      onRetry={() => {
        void query.refetch();
      }}
    />
  );
}
