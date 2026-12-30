import type { UseQueryResult } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Pagination } from '@yoke/ui';
import type { ReactNode } from 'react';
import type { useCursorPages } from '../../lib/use-cursor-pages.ts';
import { Loaded } from '../shell/loaded.tsx';

export interface DeliveryListProps<T> {
  description: string;
  /** What to say when there is nothing. */
  empty: string;
  query: UseQueryResult<{ items: T[]; nextCursor: string | null }>;
  pages: ReturnType<typeof useCursorPages>;
  /** One list item. */
  children: (delivery: T) => ReactNode;
}

/** The recent deliveries of a webhook or a subscription, one page at a time. */
export function DeliveryList<T>({ description, empty, query, pages, children }: DeliveryListProps<T>) {
  const { pageNumber, controls } = pages;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Deliveries</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <Loaded query={query} failure="The deliveries could not be loaded" headingAs="h3">
        {({ items, nextCursor }) => (
          <>
            {items.length === 0 ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">{empty}</p>
              </CardContent>
            ) : (
              <ul aria-label="Deliveries" className="divide-y divide-border border-y border-border">
                {items.map(children)}
              </ul>
            )}
            {(pageNumber > 1 || nextCursor !== null) && (
              <CardContent>
                <Pagination label="Delivery pages" {...controls(nextCursor)}>
                  Page {pageNumber}
                </Pagination>
              </CardContent>
            )}
          </>
        )}
      </Loaded>
    </Card>
  );
}
