import { Link, useMatchRoute } from '@tanstack/react-router';
import { BrandLogo, BrandMark, cn, IconButton, NavItem, PRODUCT_NAME, Tooltip, useSidebar } from '@yoke/ui';
import { type LucideIcon, MessagesSquare, PanelLeft, Search, Settings, SquarePen } from 'lucide-react';
import type { ReactElement } from 'react';
import { NEW_CHAT_ARIA_KEYS, newChatKeys } from '../../new-chat/shortcut.ts';
import { DemoBadge } from '../account-actions.tsx';
import { useOrg } from '../org-context.ts';
import { commandAriaKeys, commandKeys } from '../shortcuts.ts';
import { AccountMenu } from './account-menu.tsx';
import { SessionNav } from './session-nav.tsx';
import type { SidebarPreferences } from './sidebar-preferences.ts';

export interface AppSidebarProps {
  preferences: SidebarPreferences;
  onPreferencesChange: (change: Partial<SidebarPreferences>) => void;
  onSearch: () => void;
}

/** A new chat, search, the sessions, and at the bottom the settings and the person. */
export function AppSidebar({ preferences, onPreferencesChange, onSearch }: AppSidebarProps) {
  const { slug, access } = useOrg();
  const sidebar = useSidebar();
  const collapsed = sidebar?.collapsed ?? false;
  const params = { orgSlug: slug };
  const inAudit = Boolean(useMatchRoute()({ to: '/o/$orgSlug/audit' }));
  const toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  return (
    <nav aria-label="Main" className="flex h-full flex-col">
      {/* Room on the right for the close button of the drawer. */}
      <div
        className={cn(
          'flex shrink-0 items-center',
          collapsed ? 'flex-col gap-1.5 pt-3.5 pb-1' : 'h-14 gap-2 pr-2 pl-3.5 max-md:pr-12',
        )}
      >
        <Link
          to="/o/$orgSlug/sessions"
          params={params}
          // Otherwise it is the current page in every session, too.
          activeOptions={{ exact: true, includeSearch: false }}
          aria-label={PRODUCT_NAME}
          className="touch-target relative rounded-sm"
        >
          {collapsed ? <BrandMark /> : <BrandLogo label={null} />}
        </Link>
        {!collapsed && <DemoBadge short />}
        {sidebar?.wide && (
          <Tooltip side="right" content={`${toggleLabel} (${commandKeys('B')})`}>
            <IconButton
              label={toggleLabel}
              aria-keyshortcuts={commandAriaKeys('B')}
              className={cn('text-muted-foreground', !collapsed && 'ml-auto size-8')}
              onClick={() => {
                onPreferencesChange({ collapsed: !collapsed });
              }}
            >
              <PanelLeft aria-hidden />
            </IconButton>
          </Tooltip>
        )}
      </div>
      <ul className="grid shrink-0 gap-0.5 px-2 pt-1 pb-3">
        {access.createSessions && (
          <SidebarItem icon={SquarePen} hint={`New chat (${newChatKeys()})`} collapsed={collapsed}>
            <Link to="/o/$orgSlug/new" params={params} aria-keyshortcuts={NEW_CHAT_ARIA_KEYS}>
              <ItemText label="New chat" keys={newChatKeys()} collapsed={collapsed} />
            </Link>
          </SidebarItem>
        )}
        <SidebarItem icon={Search} hint={`Search (${commandKeys('K')})`} collapsed={collapsed}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-keyshortcuts={commandAriaKeys('K')}
            onClick={onSearch}
          >
            <ItemText label="Search" keys={commandKeys('K')} collapsed={collapsed} />
          </button>
        </SidebarItem>
      </ul>
      {collapsed ? (
        <div className="flex-1" />
      ) : (
        <SessionNav
          grouping={preferences.grouping}
          onGroupingChange={(grouping) => {
            onPreferencesChange({ grouping });
          }}
        />
      )}
      <div className={cn('grid shrink-0 gap-1 p-2', !collapsed && 'border-t border-border')}>
        <ul className="grid gap-0.5">
          {!collapsed && (
            <SidebarItem icon={MessagesSquare} hint="All sessions" collapsed={collapsed}>
              <Link
                to="/o/$orgSlug/sessions"
                params={params}
                activeOptions={{ exact: true, includeSearch: false }}
              >
                <ItemText label="All sessions" collapsed={collapsed} />
              </Link>
            </SidebarItem>
          )}
          <SidebarItem icon={Settings} hint="Settings" collapsed={collapsed}>
            {/* The audit log is one of its pages, with an address of its own. */}
            <Link to="/o/$orgSlug/settings" params={params} {...(inAudit && { 'aria-current': 'page' })}>
              <ItemText label="Settings" collapsed={collapsed} />
            </Link>
          </SidebarItem>
        </ul>
        <AccountMenu collapsed={collapsed} />
      </div>
    </nav>
  );
}

interface SidebarItemProps {
  icon: LucideIcon;
  /** The name and the keys, for the rail. */
  hint: string;
  collapsed: boolean;
  /** A link or button around an ItemText. */
  children: ReactElement;
}

function SidebarItem({ icon, hint, collapsed, children }: SidebarItemProps) {
  const item = (
    <NavItem asChild icon={icon} className="text-foreground">
      {children}
    </NavItem>
  );
  if (!collapsed) return item;
  return (
    <Tooltip side="right" content={hint}>
      {item}
    </Tooltip>
  );
}

/** The keys are not for the drawer, which is mostly on phones. In the rail the name is for screen readers, and the tooltip for everybody else. */
function ItemText({ label, keys, collapsed }: { label: string; keys?: string; collapsed: boolean }) {
  const sidebar = useSidebar();
  return (
    <>
      <span className={cn(collapsed && 'sr-only')}>{label}</span>
      {keys && sidebar?.wide && !collapsed && (
        <span aria-hidden className="ml-auto text-xs font-normal text-muted-foreground">
          {keys}
        </span>
      )}
    </>
  );
}
