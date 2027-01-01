import { useParams } from '@tanstack/react-router';
import { EmptyState, ErrorState } from '@yoke/ui';
import { Monitor } from 'lucide-react';
import type { Session } from '@yoke/contracts';
import { errorMessage } from '../../api/api-error.ts';
import { useSession } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useSessionStream } from '../chat/use-session-stream.ts';
import { useOrg } from '../shell/org-context.ts';
import { PageSkeleton } from '../shell/page-skeleton.tsx';
import { DesktopPanel } from './desktop-panel.tsx';
import { DESKTOP_REFUSALS } from './desktop-texts.ts';
import { useDesktopOffer } from './use-desktop-offer.ts';

/** The desktop alone, in a window of its own, for a second screen. */
export function DesktopPage() {
  const { slug } = useOrg();
  const { sessionId } = useParams({ from: '/o/$orgSlug/sessions/$sessionId/desktop' });
  const session = useSession(slug, sessionId);
  return (
    <main className="flex h-dvh flex-col bg-background">
      {session.data ? (
        <LiveDesktop
          initial={session.data}
          onEnded={() => {
            void session.refetch();
          }}
        />
      ) : session.isError ? (
        <div className="flex flex-1 items-center justify-center p-gutter">
          <ErrorState
            headingAs="h1"
            title="The session could not be loaded"
            message={errorMessage(session.error)}
            retrying={session.isFetching}
            onRetry={() => {
              void session.refetch();
            }}
          />
        </div>
      ) : (
        <PageSkeleton />
      )}
    </main>
  );
}

function LiveDesktop({ initial, onEnded }: { initial: Session; onEnded: () => void }) {
  const { slug } = useOrg();
  const { timeline } = useSessionStream(slug, initial.id, { onEnded });
  const session = timeline.session ?? initial;
  const offer = useDesktopOffer(slug, session);
  useDocumentTitle(`Desktop of ${session.title}`);
  if (offer && !offer.available) {
    return (
      <div className="flex flex-1 items-center justify-center p-gutter">
        <EmptyState
          headingAs="h1"
          icon={Monitor}
          title="There is no desktop to show"
          description={(offer.refusal && DESKTOP_REFUSALS[offer.refusal]) ?? 'You cannot open it here.'}
        />
      </div>
    );
  }
  return (
    <>
      <h1 className="sr-only">{`Desktop of ${session.title}`}</h1>
      <DesktopPanel
        org={slug}
        session={session}
        onPicture={null}
        onWindow={null}
        onClose={() => {
          window.close();
        }}
      />
    </>
  );
}
