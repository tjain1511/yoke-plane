import {
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
  lazyRouteComponent,
  Link,
  notFound,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';
import { Button, EmptyState, ErrorState } from '@yoke/ui';
import { Compass } from 'lucide-react';
import { OrganizationsPage, StartPage } from './features/auth/organizations-page.tsx';
import { SignInError } from './features/auth/sign-in-error.ts';
import { SignInErrorPage } from './features/auth/sign-in-error-page.tsx';
import { AutomationLayout } from './features/automation/automation-layout.tsx';
import { NewTokenSearch } from './features/automation/automation-search.ts';
import { GalleryLayout } from './features/gallery/gallery-layout.tsx';
import { MembersSearch, RulesSearch, UsageSearch } from './features/governance/governance-search.ts';
import { SessionSearch } from './features/sessions/session-search.ts';
import { FullPage } from './features/shell/full-page.tsx';
import { SessionsPage } from './features/sessions/sessions-page.tsx';
import { SettingsLayout } from './features/settings/settings-layout.tsx';
import {
  HarnessAccountsSearch,
  NewConnectorSearch,
  NewProviderSearch,
} from './features/settings/settings-search.ts';
import { OrgLayout } from './features/shell/org-layout.tsx';
import { PageSkeleton } from './features/shell/page-skeleton.tsx';
import { WorkspaceSearch } from './features/workspace/workspace-search.ts';
import { SignInSearch } from './lib/connector-sign-in.ts';
import { GitConnectSearch } from './lib/git-connect.ts';
import { fadeBetweenPages } from './lib/page-transition.ts';

// Routes are declared in code: typed without a generated file, which the read-only development
// container could not write.
const rootRoute = createRootRoute({ notFoundComponent: NotFoundPage, errorComponent: FullPageError });

const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  // Both kinds of result can end here, and share the reasons that then occur.
  validateSearch: SignInSearch.extend({ connect: GitConnectSearch.shape.connect }),
  component: StartPage,
  errorComponent: FullPageError,
});
const organizationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/organizations',
  component: OrganizationsPage,
  errorComponent: FullPageError,
});

const signInErrorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in/error',
  validateSearch: SignInError,
  component: SignInErrorPage,
  errorComponent: FullPageError,
});

const orgRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/o/$orgSlug',
  component: OrgLayout,
  errorComponent: FullPageError,
  notFoundComponent: NotFound,
});
const orgIndexRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: '/',
  beforeLoad: ({ params }) => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- how the router takes a redirect
    throw redirect({ to: '/o/$orgSlug/sessions', params, replace: true });
  },
});
const sessionsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: '/sessions',
  validateSearch: SessionSearch,
  component: SessionsPage,
});
const sessionRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: '/sessions/$sessionId',
  validateSearch: WorkspaceSearch,
  component: lazyRouteComponent(() => import('./features/chat/session-page.tsx'), 'SessionPage'),
});
/** Without the shell: it is a window of its own. */
const desktopRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: '/sessions/$sessionId/desktop',
  component: lazyRouteComponent(() => import('./features/desktop/desktop-page.tsx'), 'DesktopPage'),
});
const newChatRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: '/new',
  component: lazyRouteComponent(() => import('./features/new-chat/new-chat-page.tsx'), 'NewChatPage'),
});
/** The audit log has its own address, and is still one of the pages of the settings. */
const auditLayoutRoute = createRoute({
  getParentRoute: () => orgRoute,
  id: 'audit-layout',
  component: SettingsLayout,
});
const auditRoute = createRoute({
  getParentRoute: () => auditLayoutRoute,
  path: '/audit',
  component: lazyRouteComponent(() => import('./features/audit/audit-page.tsx'), 'AuditPage'),
});
const settingsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: '/settings',
  component: SettingsLayout,
});
const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/',
  component: lazyRouteComponent(() => import('./features/settings/settings-page.tsx'), 'SettingsPage'),
});
const providersRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/providers',
  component: lazyRouteComponent(() => import('./features/settings/providers-page.tsx'), 'ProvidersPage'),
});
const newProviderRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/providers/new',
  validateSearch: NewProviderSearch,
  component: lazyRouteComponent(() => import('./features/settings/new-provider-page.tsx'), 'NewProviderPage'),
});
const providerRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/providers/$profileId',
  component: lazyRouteComponent(() => import('./features/settings/provider-page.tsx'), 'ProviderPage'),
});
const harnessAccountsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/harness-accounts',
  validateSearch: HarnessAccountsSearch,
  component: lazyRouteComponent(
    () => import('./features/settings/harness-accounts-page.tsx'),
    'HarnessAccountsPage',
  ),
});
const connectorsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/connectors',
  component: lazyRouteComponent(() => import('./features/connectors/connectors-page.tsx'), 'ConnectorsPage'),
});
const newConnectorRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/connectors/new',
  validateSearch: NewConnectorSearch,
  component: lazyRouteComponent(
    () => import('./features/connectors/new-connector-page.tsx'),
    'NewConnectorPage',
  ),
});
const connectorRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/connectors/$connectorId',
  validateSearch: SignInSearch,
  component: lazyRouteComponent(() => import('./features/connectors/connector-page.tsx'), 'ConnectorPage'),
});
const skillsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/skills',
  component: lazyRouteComponent(() => import('./features/skills/skills-page.tsx'), 'SkillsPage'),
});
const newSkillRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/skills/new',
  component: lazyRouteComponent(() => import('./features/skills/new-skill-page.tsx'), 'NewSkillPage'),
});
const skillRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/skills/$skillId',
  component: lazyRouteComponent(() => import('./features/skills/skill-page.tsx'), 'SkillPage'),
});
const pluginsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/plugins',
  component: lazyRouteComponent(() => import('./features/plugins/plugins-page.tsx'), 'PluginsPage'),
});
const newPluginRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/plugins/new',
  component: lazyRouteComponent(() => import('./features/plugins/new-plugin-page.tsx'), 'NewPluginPage'),
});
const pluginRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/plugins/$pluginId',
  component: lazyRouteComponent(() => import('./features/plugins/plugin-page.tsx'), 'PluginPage'),
});
const secretsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/secrets',
  component: lazyRouteComponent(() => import('./features/secrets/secrets-page.tsx'), 'SecretsPage'),
});
const newSecretSourceRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/secrets/new',
  component: lazyRouteComponent(
    () => import('./features/secrets/new-secret-source-page.tsx'),
    'NewSecretSourcePage',
  ),
});
const secretSourceRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/secrets/$sourceId',
  component: lazyRouteComponent(
    () => import('./features/secrets/secret-source-page.tsx'),
    'SecretSourcePage',
  ),
});
const gitRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/git',
  validateSearch: GitConnectSearch,
  component: lazyRouteComponent(() => import('./features/git/git-page.tsx'), 'GitPage'),
});
const sshKeysRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/ssh-keys',
  component: lazyRouteComponent(() => import('./features/connect/ssh-keys-page.tsx'), 'SshKeysPage'),
});
const rulesRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/rules',
  validateSearch: RulesSearch,
  component: lazyRouteComponent(() => import('./features/governance/rules-page.tsx'), 'RulesPage'),
});
const usageRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/usage',
  validateSearch: UsageSearch,
  component: lazyRouteComponent(() => import('./features/governance/usage-page.tsx'), 'UsagePage'),
});
const membersRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/members',
  validateSearch: MembersSearch,
  component: lazyRouteComponent(() => import('./features/governance/members-page.tsx'), 'MembersPage'),
});
const automationRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/automation',
  component: AutomationLayout,
});
const automationIndexRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/',
  beforeLoad: ({ params }) => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- how the router takes a redirect
    throw redirect({ to: '/o/$orgSlug/settings/automation/tokens', params, replace: true });
  },
});
const tokensRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/tokens',
  component: lazyRouteComponent(() => import('./features/automation/tokens-page.tsx'), 'TokensPage'),
});
const newTokenRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/tokens/new',
  validateSearch: NewTokenSearch,
  component: lazyRouteComponent(() => import('./features/automation/new-token-page.tsx'), 'NewTokenPage'),
});
const accountPoolsRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/pools',
  component: lazyRouteComponent(
    () => import('./features/automation/account-pools-page.tsx'),
    'AccountPoolsPage',
  ),
});
const webhooksRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/webhooks',
  component: lazyRouteComponent(() => import('./features/automation/webhooks-page.tsx'), 'WebhooksPage'),
});
const newWebhookRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/webhooks/new',
  component: lazyRouteComponent(() => import('./features/automation/new-webhook-page.tsx'), 'NewWebhookPage'),
});
const webhookRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/webhooks/$webhookId',
  component: lazyRouteComponent(() => import('./features/automation/webhook-page.tsx'), 'WebhookPage'),
});
const eventsRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/events',
  component: lazyRouteComponent(() => import('./features/automation/events-page.tsx'), 'EventsPage'),
});
const newEventSubscriptionRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/events/new',
  component: lazyRouteComponent(
    () => import('./features/automation/new-event-subscription-page.tsx'),
    'NewEventSubscriptionPage',
  ),
});
const eventSubscriptionRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/events/$subscriptionId',
  component: lazyRouteComponent(
    () => import('./features/automation/event-subscription-page.tsx'),
    'EventSubscriptionPage',
  ),
});

const galleryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/gallery',
  beforeLoad: () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- how the router takes "not found"
    if (!import.meta.env.DEV) throw notFound();
  },
  component: GalleryLayout,
});
const galleryIndexRoute = createRoute({
  getParentRoute: () => galleryRoute,
  path: '/',
  component: lazyRouteComponent(() => import('./features/gallery/gallery-page.tsx'), 'GalleryPage'),
});

const brandRoute = createRoute({
  getParentRoute: () => galleryRoute,
  path: '/brand',
  component: lazyRouteComponent(() => import('./features/gallery/brand-page.tsx'), 'BrandPage'),
});
const motionRoute = createRoute({
  getParentRoute: () => galleryRoute,
  path: '/motion',
  component: lazyRouteComponent(() => import('./features/gallery/motion-page.tsx'), 'MotionPage'),
});

const routeTree = rootRoute.addChildren([
  startRoute,
  organizationsRoute,
  signInErrorRoute,
  orgRoute.addChildren([
    orgIndexRoute,
    sessionsRoute,
    sessionRoute,
    desktopRoute,
    newChatRoute,
    auditLayoutRoute.addChildren([auditRoute]),
    settingsRoute.addChildren([
      settingsIndexRoute,
      providersRoute,
      newProviderRoute,
      providerRoute,
      harnessAccountsRoute,
      connectorsRoute,
      newConnectorRoute,
      connectorRoute,
      skillsRoute,
      newSkillRoute,
      skillRoute,
      pluginsRoute,
      newPluginRoute,
      pluginRoute,
      secretsRoute,
      newSecretSourceRoute,
      secretSourceRoute,
      gitRoute,
      sshKeysRoute,
      rulesRoute,
      usageRoute,
      membersRoute,
      automationRoute.addChildren([
        automationIndexRoute,
        tokensRoute,
        newTokenRoute,
        accountPoolsRoute,
        webhooksRoute,
        newWebhookRoute,
        webhookRoute,
        eventsRoute,
        newEventSubscriptionRoute,
        eventSubscriptionRoute,
      ]),
    ]),
  ]),
  galleryRoute.addChildren([galleryIndexRoute, brandRoute, motionRoute]),
]);

/** Tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    defaultPreload: 'intent',
    scrollRestoration: true,
    defaultErrorComponent: RouteError,
    defaultPendingComponent: PageSkeleton,
    ...(history && { history }),
  });
  fadeBetweenPages(router);
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

/** Inside the shell of an organization. */
function NotFound() {
  return (
    <EmptyState
      icon={Compass}
      headingAs="h1"
      title="Page not found"
      description="The address may be wrong, or the page may have moved."
      action={
        <Button asChild variant="outline">
          <Link to="/">Go to the start page</Link>
        </Button>
      }
    />
  );
}

function NotFoundPage() {
  return (
    <FullPage>
      <NotFound />
    </FullPage>
  );
}

/** For errors outside of the shell, which has a header of its own. */
function FullPageError(props: ErrorComponentProps) {
  return (
    <FullPage>
      <RouteError {...props} />
    </FullPage>
  );
}

function RouteError({ reset }: ErrorComponentProps) {
  return (
    <ErrorState
      headingAs="h1"
      message="This page could not be shown. Try again in a moment."
      onRetry={reset}
    />
  );
}
