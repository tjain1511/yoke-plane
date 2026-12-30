import { Link } from '@tanstack/react-router';
import { Button, EmptyState } from '@yoke/ui';
import { Unplug } from 'lucide-react';
import type { SignInProblemText } from '../../lib/connector-sign-in.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { FullPage } from '../shell/full-page.tsx';

/** A sign-in to another system that ended without a page to go back to. Works for anybody. */
export function SignInEnded({ about, text }: { about: string; text: SignInProblemText }) {
  useDocumentTitle(text.title);
  return (
    <FullPage>
      <EmptyState
        headingAs="h1"
        icon={Unplug}
        title={text.title}
        description={`This was about ${about}. ${text.description}`}
        action={
          <Button asChild>
            <Link to="/" search={{}} replace>
              Continue to Yoke Plane
            </Link>
          </Button>
        }
      />
    </FullPage>
  );
}
