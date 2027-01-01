import type { Me, Organization } from '@yoke/contracts';
import { Link, Outlet, useLocation, useMatchRoute, useParams } from '@tanstack/react-router';
import { AppShell, Button, cn, EmptyState, TopBar, useWideShell } from '@yoke/ui';
import { Building2, SquarePen } from 'lucide-react';
import { Suspense, useState } from 'react';
import { useForgetOtherOrganizations } from '../../api/queries.ts';
import { accessOf } from '../../lib/access.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { NoOrganization } from '../auth/no-organization.tsx';
import { SignedIn } from '../auth/signed-in.tsx';
import { useNewChatShortcut } from '../new-chat/shortcut.ts';
import { SignInProvider } from '../secrets/sign-in-again.tsx';
import { SignInBanner } from '../secrets/sign-in-banner.tsx';
import { SettingsBack } from '../settings/settings-layout.tsx';
import { settingsParent } from '../settings/settings-pages.ts';
import { FullPage } from './full-page.tsx';
import { OfflineNote, PageProgress } from './live-signs.tsx';
import { OrgContext } from './org-context.ts';
import { PageSkeleton } from './page-skeleton.tsx';
import { SearchDialog } from './search-dialog.tsx';
import { useCommandKeys } from './shortcuts.ts';
import { AppSidebar } from './sidebar/app-sidebar.tsx';
import { useSidebarPreferences } from './sidebar/sidebar-preferences.ts';

export function OrgLayout() {
  const { orgSlug } = useParams({ from: '/o/$orgSlug' });
  useForgetOtherOrganizations(orgSlug);
  return (
    <SignedIn>
      {(me) => {
        const organization = me.organizations.find(({ slug }) => slug === orgSlug);
        if (me.organizations.length === 0) return <NoOrganization me={me} />;
        return organization ? (
          // The key drops every state of the previous organization, such as open pages of a list.
          <OrgShell key={orgSlug} me={me} organization={organization} />
        ) : (
          <OrganizationNotFound />
        );
      }}
    </SignedIn>
  );
}

function OrgShell({ me, organization }: { me: Me; organization: Organization }) {
  const params = { orgSlug: organization.slug };
  const access = accessOf(organization.role);
  const matchRoute = useMatchRoute();
  const pathname = useLocation({ select: (location) => location.pathname });
  const inSession = Boolean(matchRoute({ to: '/o/$orgSlug/sessions/$sessionId' }));
  const inChat = inSession || Boolean(matchRoute({ to: '/o/$orgSlug/new' }));
  // The way back takes the place of the menu there, and says enough about where one is.
  const inSettings = settingsParent(pathname, organization.slug);
  const [preferences, changePreferences] = useSidebarPreferences(me.user.id);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const wide = useWideShell();
  const search = () => {
    setDrawerOpen(false);
    setSearchOpen(true);
  };
  useNewChatShortcut(organization.slug, access.createSessions);
  useCommandKeys({
    k: search,
    b: () => {
      if (wide) changePreferences({ collapsed: !preferences.collapsed });
      else setDrawerOpen(true);
    },
  });

  // A window of its own, without a way to other pages.
  if (matchRoute({ to: '/o/$orgSlug/sessions/$sessionId/desktop' })) {
    return (
      <OrgContext value={{ me, organization }}>
        <Suspense fallback={<PageSkeleton />}>
          <Outlet />
        </Suspense>
        <OfflineNote />
      </OrgContext>
    );
  }

  return (
    <OrgContext value={{ me, organization }}>
      <SignInProvider>
        <AppShell
          fill={inChat}
          collapsed={preferences.collapsed}
          drawerOpen={drawerOpen}
          onDrawerOpenChange={setDrawerOpen}
          sidebar={
            <AppSidebar preferences={preferences} onPreferencesChange={changePreferences} onSearch={search} />
          }
          topBar={
            // A session has a header of its own, and a phone no room for two.
            !inSession && (
              <TopBar
                narrowOnly
                back={inSettings && <SettingsBack className="pointer-coarse:px-2" />}
                actions={
                  access.createSessions && (
                    <Button asChild variant="ghost" size="icon">
                      <Link to="/o/$orgSlug/new" params={params} aria-label="New chat">
                        <SquarePen aria-hidden />
                      </Link>
                    </Button>
                  )
                }
              >
                {!inSettings && (
                  <span className="block truncate text-sm font-medium">{organization.name}</span>
                )}
              </TopBar>
            )
          }
        >
          <SignInBanner inChat={inChat} />
          {/* The same elements for every page: another tree would mount the chat, and its stream, twice. */}
          <div
            className={
              inChat
                ? 'flex min-h-0 flex-1 flex-col'
                : cn('pages mx-auto w-full', inSettings === undefined ? 'max-w-5xl' : 'max-w-6xl')
            }
          >
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
          </div>
        </AppShell>
      </SignInProvider>
      <PageProgress />
      <OfflineNote />
      {searchOpen && (
        <SearchDialog
          onClose={() => {
            setSearchOpen(false);
          }}
        />
      )}
    </OrgContext>
  );
}

/** Does not say whether the organization exists: the API does not either. */
function OrganizationNotFound() {
  useDocumentTitle('Organization not found');
  return (
    <FullPage>
      <EmptyState
        headingAs="h1"
        icon={Building2}
        title="Organization not found"
        description="It may have been renamed, or you may no longer be a member."
        action={
          <Button asChild variant="outline">
            <Link to="/organizations">Choose an organization</Link>
          </Button>
        }
      />
    </FullPage>
  );
}
