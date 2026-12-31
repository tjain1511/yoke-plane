import type { UseQueryResult } from '@tanstack/react-query';
import { List, Pagination, Panel, Section } from '@yoke/ui';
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
    <Section title="Deliveries" description={description}>
      <Loaded query={query} failure="The deliveries could not be loaded" headingAs="h3">
        {({ items, nextCursor }) => (
          <>
            {items.length === 0 ? (
              <Panel>
                <p className="text-sm text-muted-foreground">{empty}</p>
              </Panel>
            ) : (
              <List label="Deliveries">{items.map(children)}</List>
            )}
            {(pageNumber > 1 || nextCursor !== null) && (
              <Pagination label="Delivery pages" {...controls(nextCursor)}>
                Page {pageNumber}
              </Pagination>
            )}
          </>
        )}
      </Loaded>
    </Section>
  );
}
