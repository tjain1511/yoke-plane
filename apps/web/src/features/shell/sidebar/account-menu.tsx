import { Link } from '@tanstack/react-router';
import {
  Avatar,
  Badge,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  ThemeMenuItems,
} from '@yoke/ui';
import { ChevronsUpDown, LogOut, ScrollText, SwatchBook } from 'lucide-react';
import { useSignOutAction } from '../account-actions.tsx';
import { useOrg } from '../org-context.ts';
import { useSwitchTo } from '../use-switch-to.ts';

/** Who is signed in and where, at the bottom of the sidebar. In the rail only the picture. */
export function AccountMenu({ collapsed }: { collapsed: boolean }) {
  const { me, organization, slug, access } = useOrg();
  const { user, organizations } = me;
  const switchTo = useSwitchTo();
  const { signOut, isPending } = useSignOutAction();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={isPending}
          className={cn(
            'flex h-11 w-full items-center gap-2.5 rounded-md text-left text-sm transition-colors',
            'hover:bg-accent disabled:opacity-50 data-[state=open]:bg-accent',
            collapsed ? 'justify-center' : 'px-1.5',
          )}
        >
          <span className="sr-only">Account: </span>
          <Avatar decorative size="sm" name={user.displayName} className="border border-border" />
          <span className={cn('grid min-w-0 flex-1', collapsed && 'sr-only')}>
            <span className="truncate leading-tight font-medium">{user.displayName}</span>
            <span className="sr-only">, </span>
            <span className="truncate text-xs leading-tight text-muted-foreground">{organization.name}</span>
          </span>
          {!collapsed && (
            <ChevronsUpDown aria-hidden className="mr-1 size-4 shrink-0 text-muted-foreground" />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={collapsed ? 'right' : 'top'}
        align={collapsed ? 'end' : 'start'}
        className="w-60"
      >
        <div className="grid gap-0.5 px-2 py-1.5 text-sm">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{user.displayName}</span>
            <Badge variant="outline">{organization.role}</Badge>
          </span>
          <span className="truncate text-xs text-muted-foreground">{user.email}</span>
        </div>
        <DropdownMenuSeparator />
        {organizations.length > 1 && (
          <>
            <DropdownMenuLabel>Organization</DropdownMenuLabel>
            <DropdownMenuRadioGroup aria-label="Organization" value={slug} onValueChange={switchTo}>
              {organizations.map(({ slug: value, name }) => (
                <DropdownMenuRadioItem key={value} value={value}>
                  <Avatar decorative size="xs" name={name} className="rounded-sm" />
                  <span className="truncate">{name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <ThemeMenuItems />
        <DropdownMenuSeparator />
        {access.readAudit && (
          <DropdownMenuItem asChild>
            <Link to="/o/$orgSlug/audit" params={{ orgSlug: slug }}>
              <ScrollText aria-hidden />
              Audit log
            </Link>
          </DropdownMenuItem>
        )}
        {import.meta.env.DEV && (
          <DropdownMenuItem asChild>
            <Link to="/gallery">
              <SwatchBook aria-hidden />
              Gallery
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={signOut}>
          <LogOut aria-hidden />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
