import type { Me } from '@yoke/contracts';
import { Button, EmptyState } from '@yoke/ui';
import { Building2 } from 'lucide-react';
import { useMe } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { AccountActions } from '../shell/account-actions.tsx';
import { FullPage } from '../shell/full-page.tsx';

/** For someone who is signed in but belongs to no organization, whatever address they opened. */
export function NoOrganization({ me }: { me: Me }) {
  useDocumentTitle('No organization');
  const again = useMe();
  return (
    <FullPage actions={<AccountActions user={me.user} />}>
      <EmptyState
        headingAs="h1"
        icon={Building2}
        title="You are not in an organization yet"
        description={`Ask an administrator to add ${me.user.email}. If you have another account, sign out and use that one.`}
        action={
          <Button
            variant="outline"
            loading={again.isFetching}
            onClick={() => {
              void again.refetch();
            }}
          >
            Check again
          </Button>
        }
      />
    </FullPage>
  );
}
