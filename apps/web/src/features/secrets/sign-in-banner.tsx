import type { SecretSourceView } from '@yoke/contracts';
import { cn, IconButton } from '@yoke/ui';
import { KeyRound, X } from 'lucide-react';
import { useState } from 'react';
import { useSecretSources } from '../../api/secrets-queries.ts';
import { useNow } from '../../lib/use-now.ts';
import { useOrg } from '../shell/org-context.ts';
import { signInEnd } from './secrets.ts';
import { SignInAgain } from './sign-in-again.tsx';

/** Somebody who has this long left would be interrupted soon. */
const SOON_MS = 15 * 60_000;

/** The one for whose sign-in nobody else can stand in, once it has ended or is about to. */
function endingSignIn(
  sources: readonly SecretSourceView[],
  userId: string,
  now: number,
): SecretSourceView | undefined {
  return sources.find(({ status, bindings, signIn, failure }) => {
    if (status === 'disabled' || bindings === 0 || signIn?.user?.id !== userId) return false;
    if (signIn.status === 'ended') return true;
    // Begun again and not finished.
    if (signIn.status === 'pending') return failure?.code === 'sign_in_required';
    return (
      signIn.status === 'signed_in' && signIn.endsAt !== null && Date.parse(signIn.endsAt) - now < SOON_MS
    );
  });
}

const DISMISSED = 'yoke-sign-in-note';
const readDismissed = () => {
  try {
    return localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
};

/** Offers whoever signed in to AWS for a connection to do it again, before or after it ended. */
export function SignInBanner({ inChat }: { inChat: boolean }) {
  const { slug, me, access } = useOrg();
  const now = useNow();
  const sources = useSecretSources(slug, { enabled: access.useSecrets });
  const [dismissed, setDismissed] = useState(readDismissed);
  const source = endingSignIn(sources.data?.items ?? [], me.user.id, now);
  if (!source?.signIn) return null;
  const end = source.signIn.status === 'pending' ? { ended: true } : signInEnd(source.signIn, now);
  // Put away before it ended, it comes back once.
  const key = [source.id, source.signIn.signedInAt, end?.ended].join(' ');
  if (!end || dismissed === key) return null;
  return (
    <section
      aria-label="Sign-in to AWS"
      className={cn(
        'flex shrink-0 items-center gap-2 border-border bg-muted/50 py-1 text-sm',
        // A chat goes to the edges, other pages have a margin.
        inChat ? 'border-b px-gutter' : 'mb-6 rounded-lg border px-4',
      )}
    >
      <KeyRound aria-hidden className="size-4 shrink-0 text-warning" />
      <p className="min-w-0 flex-1 wrap-anywhere">
        {end.ended
          ? `Your AWS sign-in for ${source.name} has expired.`
          : `Your AWS sign-in for ${source.name} expires soon.`}
      </p>
      <SignInAgain sourceId={source.id} name={source.name} variant="outline" />
      <IconButton
        label="Not now"
        className="size-8"
        onClick={() => {
          setDismissed(key);
          try {
            localStorage.setItem(DISMISSED, key);
          } catch {
            // Then it is back with the next page load.
          }
        }}
      >
        <X aria-hidden />
      </IconButton>
    </section>
  );
}
