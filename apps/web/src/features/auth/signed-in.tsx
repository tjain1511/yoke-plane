import type { Me } from '@yoke/contracts';
import { ErrorState } from '@yoke/ui';
import type { ReactNode } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useMe } from '../../api/queries.ts';
import { FullPage, LoadingPage } from '../shell/full-page.tsx';
import { LandingPage } from './landing-page.tsx';

/** The route guard: renders its children only once it is known who is asking. */
export function SignedIn({ children }: { children: (me: Me) => ReactNode }) {
  const me = useMe();
  if (me.data) return children(me.data);
  if (me.data === null) return <LandingPage />;
  if (!me.isError) return <LoadingPage label="Loading your account" />;
  return (
    <FullPage>
      <ErrorState
        headingAs="h1"
        title="Yoke Plane cannot be reached"
        message={errorMessage(me.error)}
        retrying={me.isFetching}
        onRetry={() => {
          void me.refetch();
        }}
      />
    </FullPage>
  );
}
