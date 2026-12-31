import { Outlet } from '@tanstack/react-router';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';

/** What all pages of the automation need. Where they are is said by the navigation of the settings. */
export function AutomationLayout() {
  const { access } = useOrg();
  if (!access.manageOwnTokens) return <NoPermission need="the member role to use automation" />;
  return <Outlet />;
}
