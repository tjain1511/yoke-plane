import type { SecretBindingView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import type { SessionAccess } from '../../lib/access.ts';
import { useOrg } from '../shell/org-context.ts';
import { SignInAgain } from './sign-in-again.tsx';

/** Looks like a link in a sentence, and is as large as a finger where there is one. */
const inText = 'h-auto p-0 text-xs pointer-coarse:min-h-11 pointer-coarse:text-xs';

/** What whoever looks at a session can do about a connection that does not work. */
export function ConnectionAction({
  source,
  access,
}: {
  source: SecretBindingView['source'];
  /** To the session: its owner also owns the personal connections that it has. */
  access: SessionAccess;
}) {
  const { slug, access: inOrg } = useOrg();
  if (source.problem === null) return null;
  const personal = source.scope === 'personal';
  if (!(personal ? access === 'write' : inOrg.manageSecrets)) {
    return personal ? null : <span>Ask an administrator to look at it.</span>;
  }
  if (source.problem.code === 'sign_in_required' && source.signIn?.own) {
    return <SignInAgain sourceId={source.id} name={source.name} variant="link" className={inText} />;
  }
  return (
    <Link
      to="/o/$orgSlug/settings/secrets/$sourceId"
      params={{ orgSlug: slug, sourceId: source.id }}
      aria-label={`Open connection ${source.name}`}
      className="touch-target touch-target-text relative rounded-sm underline underline-offset-4"
    >
      Open connection
    </Link>
  );
}
