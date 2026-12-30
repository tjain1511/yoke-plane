import type { Me } from '@yoke/contracts';
import { Link, Navigate, useSearch } from '@tanstack/react-router';
import { Avatar, Badge } from '@yoke/ui';
import { ChevronRight } from 'lucide-react';
import { describeSignIn, signInResult } from '../../lib/connector-sign-in.ts';
import { connectResult, describeConnect, GitConnectSearch } from '../../lib/git-connect.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { AccountActions } from '../shell/account-actions.tsx';
import { FullPage } from '../shell/full-page.tsx';
import { NoOrganization } from './no-organization.tsx';
import { SignInEnded } from './sign-in-ended.tsx';
import { SignedIn } from './signed-in.tsx';

/** `/`: straight to work when the organization is clear, otherwise to the picker. */
export function StartPage() {
  const { signIn, connect, reason } = useSearch({ from: '/' });
  // The API did not know to which page the browser came back, or who is in front of it.
  const connector = signInResult({ signIn, reason });
  const connectorProblem = connector && describeSignIn(connector);
  if (connectorProblem) return <SignInEnded about="a connector" text={connectorProblem} />;
  const git = connectResult(GitConnectSearch.parse({ connect, reason }));
  const gitProblem = git && describeConnect(git);
  if (gitProblem) return <SignInEnded about="a git account" text={gitProblem} />;
  return (
    <SignedIn>
      {({ activeOrganizationSlug, organizations }) => {
        const only = organizations.length === 1 ? organizations[0]?.slug : undefined;
        // A membership can end while the organization is still the active one.
        const active = organizations.find(({ slug }) => slug === activeOrganizationSlug)?.slug;
        const orgSlug = active ?? only;
        return orgSlug ? (
          <Navigate replace to="/o/$orgSlug/sessions" params={{ orgSlug }} />
        ) : (
          <Navigate replace to="/organizations" />
        );
      }}
    </SignedIn>
  );
}

export function OrganizationsPage() {
  return (
    <SignedIn>
      {(me) => (me.organizations.length === 0 ? <NoOrganization me={me} /> : <OrganizationPicker me={me} />)}
    </SignedIn>
  );
}

function OrganizationPicker({ me }: { me: Me }) {
  useDocumentTitle('Organizations');
  return (
    <FullPage actions={<AccountActions user={me.user} />}>
      <div className="grid w-full max-w-md gap-6">
        <h1 className="text-2xl font-semibold tracking-tight">Choose an organization</h1>
        <ul className="grid gap-2">
          {me.organizations.map(({ slug, name, role }) => (
            <li key={slug}>
              <Link
                to="/o/$orgSlug/sessions"
                params={{ orgSlug: slug }}
                className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-xs transition-colors hover:bg-muted/50"
              >
                <Avatar decorative name={name} />
                <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                <Badge variant="outline">{role}</Badge>
                <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </FullPage>
  );
}
