import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { SubNav } from '@yoke/ui';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';

/** The pages of the area. What a role cannot use is not listed, and says so when it is opened. */
export function AutomationLayout() {
  const { slug, access } = useOrg();
  const pathname = useLocation({ select: (location) => location.pathname });
  const params = { orgSlug: slug };
  if (!access.manageOwnTokens) return <NoPermission need="the member role to use automation" />;
  return (
    <div className="grid grid-cols-1 gap-6">
      <SubNav label="Automation" current={pathname}>
        <Link
          to="/o/$orgSlug/settings/automation/tokens"
          params={params}
          activeOptions={{ includeSearch: false }}
        >
          API tokens
        </Link>
        <Link to="/o/$orgSlug/settings/automation/pools" params={params}>
          Account pools
        </Link>
        {access.manageAutomation && (
          <>
            <Link to="/o/$orgSlug/settings/automation/webhooks" params={params}>
              Webhooks
            </Link>
            <Link to="/o/$orgSlug/settings/automation/events" params={params}>
              Events
            </Link>
          </>
        )}
      </SubNav>
      <div className="pages min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
