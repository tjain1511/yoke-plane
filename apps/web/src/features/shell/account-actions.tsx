import type { Me } from '@yoke/contracts';
import {
  Avatar,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  ThemeToggle,
  toast,
} from '@yoke/ui';
import { LogOut } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { useSignOut } from '../../api/queries.ts';
import { useServices } from '../../services.tsx';
import { clearDrafts } from '../chat/drafts.ts';

/** `short` is for the sidebar, which has little room beside the logo. */
export function DemoBadge({ short = false }: { short?: boolean }) {
  const { demo } = useServices();
  if (!demo) return null;
  return (
    <Badge variant="warning" title="Demo data">
      {short ? 'Demo' : 'Demo data'}
    </Badge>
  );
}

/** Forgets what was typed only once the person is signed out. */
export function useSignOutAction() {
  const { mutate, isPending } = useSignOut();
  const signOut = () => {
    mutate(undefined, {
      onSuccess: clearDrafts,
      onError: (error) => {
        toast({
          title: 'You are still signed in',
          description: errorMessage(error),
          variant: 'destructive',
        });
      },
    });
  };
  return { signOut, isPending };
}

/** The right side of the header where no organization is chosen. Inside one, the sidebar has all of this. */
export function AccountActions({ user }: { user: Me['user'] }) {
  const { signOut, isPending } = useSignOutAction();
  return (
    <>
      <DemoBadge />
      <ThemeToggle />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" loading={isPending}>
            <span className="sr-only">Account</span>
            <Avatar decorative size="sm" name={user.displayName} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <div className="grid gap-1 px-2 py-1.5 text-sm">
            <span className="truncate font-medium">{user.displayName}</span>
            <span className="truncate text-muted-foreground">{user.email}</span>
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={signOut}>
            <LogOut aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
