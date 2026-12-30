import { useSearch } from '@tanstack/react-router';
import { Button, EmptyState } from '@yoke/ui';
import { LogIn, ShieldAlert } from 'lucide-react';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useServices } from '../../services.tsx';
import { FullPage } from '../shell/full-page.tsx';
import { SIGN_IN_ERRORS } from './sign-in-error.ts';

/** Where the API sends a browser whose sign-in failed. Does not ask who is signed in. */
export function SignInErrorPage() {
  const { reason } = useSearch({ from: '/sign-in/error' });
  const { signIn } = useServices();
  const { title, description } = SIGN_IN_ERRORS[reason];
  useDocumentTitle(title);
  return (
    <FullPage>
      <EmptyState
        headingAs="h1"
        icon={ShieldAlert}
        title={title}
        description={description}
        action={
          <Button
            onClick={() => {
              signIn('/');
            }}
          >
            <LogIn aria-hidden />
            Try again
          </Button>
        }
      />
    </FullPage>
  );
}
