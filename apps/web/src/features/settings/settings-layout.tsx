import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { SubNav } from '@yoke/ui';
import { Suspense } from 'react';
import { PageSkeleton } from '../shell/page-skeleton.tsx';
import { useOrg } from '../shell/org-context.ts';
import { settingsPages } from './settings-pages.ts';

export function SettingsLayout() {
  const { slug, access } = useOrg();
  const pathname = useLocation({ select: (location) => location.pathname });
  const params = { orgSlug: slug };
  return (
    <div className="grid grid-cols-1 gap-6">
      <SubNav label="Settings" current={pathname}>
        {settingsPages(access).map(({ to, label }) => (
          <Link
            key={to}
            to={to}
            params={params}
            activeOptions={{ exact: to === '/o/$orgSlug/settings', includeSearch: false }}
          >
            {label}
          </Link>
        ))}
      </SubNav>
      <div className="pages min-w-0">
        <Suspense fallback={<PageSkeleton />}>
          <Outlet />
        </Suspense>
      </div>
    </div>
  );
}
