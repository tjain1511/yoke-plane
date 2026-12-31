import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { BackLink, SettingsShell, useWideSettings, useWideShell } from '@yoke/ui';
import { Suspense } from 'react';
import { PageSkeleton } from '../shell/page-skeleton.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SettingsNavigation } from './settings-navigation.tsx';
import { SETTINGS, settingsParent } from './settings-pages.ts';

/** One level up from a page of the settings. Null where there is nothing above that is not on screen. */
export function SettingsBack({ className }: { className?: string }) {
  const { slug } = useOrg();
  const pathname = useLocation({ select: (location) => location.pathname });
  const parent = settingsParent(pathname, slug);
  const wide = useWideSettings();
  // Beside the navigation, only a page that a list opened needs a way back.
  if (!parent || (wide && parent === SETTINGS)) return null;
  const label = parent === SETTINGS ? 'Settings' : parent.label;
  return (
    <BackLink asChild className={className}>
      <Link to={parent.to} params={{ orgSlug: slug }} aria-label={`Back to ${label}`}>
        <span className="truncate">{label}</span>
      </Link>
    </BackLink>
  );
}

export function SettingsLayout() {
  const { slug } = useOrg();
  const pathname = useLocation({ select: (location) => location.pathname });
  const arrived = useLocation({ select: ({ state }) => state.__TSR_index > 0 });
  // On a phone the way back is in the bar at the top.
  const inPage = useWideShell() && settingsParent(pathname, slug);
  const wide = useWideSettings();
  const hasBack = inPage && !(wide && inPage === SETTINGS);
  return (
    <SettingsShell
      navigation={<SettingsNavigation variant="list" />}
      path={pathname}
      arrived={arrived}
      back={hasBack ? <SettingsBack /> : null}
    >
      <Suspense fallback={<PageSkeleton />}>
        <Outlet />
      </Suspense>
    </SettingsShell>
  );
}
