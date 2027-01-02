import { type LucideIcon, Menu, Monitor, Moon, Sun } from 'lucide-react';
import { Slot } from 'radix-ui';
import {
  type ComponentPropsWithoutRef,
  createContext,
  forwardRef,
  type ReactNode,
  useContext,
  useState,
} from 'react';
import { cn } from '../lib/cn.ts';
import { useMediaQuery } from '../lib/use-media-query.ts';
import { type Theme, useTheme } from '../theme/theme.tsx';
import { IconButton } from './button.tsx';
import { Sheet, SheetContent, SheetTitle } from './dialog.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './dropdown-menu.tsx';
import { ScrollEdge } from './scroll-edge.tsx';

/** From this width on the sidebar stands beside the page. Below it is a drawer. */
const WIDE = '(min-width: 48rem)';

export interface SidebarState {
  /** Beside the page. Otherwise it is a drawer, opened from the TopBar. */
  wide: boolean;
  /** Only a rail of icons. Never in the drawer. */
  collapsed: boolean;
  setDrawerOpen: (open: boolean) => void;
}

const SidebarContext = createContext<SidebarState | null>(null);

/** Where a phone shows the main action of the page: a bar below it that stays in view. */
const ActionBarContext = createContext<HTMLElement | null>(null);
export const useActionBar = () => useContext(ActionBarContext);

/** How the sidebar is shown. Null outside of an AppShell. */
export const useSidebar = () => useContext(SidebarContext);
export const useWideShell = () => useMediaQuery(WIDE);

export interface AppShellProps {
  /** Normally a Sidebar. */
  sidebar: ReactNode;
  /** Normally a TopBar. Null for a page that has a header with a NavigationButton of its own. */
  topBar: ReactNode;
  children: ReactNode;
  /** The content fills the window and scrolls inside itself, without padding, as in a chat. */
  fill?: boolean;
  /** Shows the sidebar as a rail of icons, where it stands beside the page. */
  collapsed?: boolean;
  /** For an app that opens the drawer in other ways too. */
  drawerOpen?: boolean;
  onDrawerOpenChange?: (open: boolean) => void;
}

export function AppShell({
  sidebar,
  topBar,
  children,
  fill = false,
  collapsed = false,
  drawerOpen,
  onDrawerOpenChange,
}: AppShellProps) {
  const wide = useWideShell();
  const [ownOpen, setOwnOpen] = useState(false);
  const [actionBar, setActionBar] = useState<HTMLElement | null>(null);
  const open = drawerOpen ?? ownOpen;
  const setDrawerOpen = onDrawerOpenChange ?? setOwnOpen;
  const isRail = wide && collapsed;
  return (
    <SidebarContext value={{ wide, collapsed: isRail, setDrawerOpen }}>
      <a
        href="#content"
        className="fixed top-2 left-2 z-(--z-tooltip) -translate-y-16 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground focus:translate-y-0"
      >
        Skip to content
      </a>
      <div
        className={cn(
          'flex animate-fade-in pr-safe-right pl-safe-left',
          // Cut off and not hidden: what is hidden can still be scrolled to by the focus or a script.
          fill ? 'relative h-dvh overflow-clip' : 'min-h-dvh',
        )}
      >
        {wide ? (
          <aside
            aria-label="Sidebar"
            className={cn(
              'sticky top-0 h-dvh shrink-0 overflow-hidden border-r border-border bg-panel',
              'transition-[width] duration-(--duration-normal) ease-standard',
              isRail ? 'w-13' : 'w-64',
            )}
          >
            {/* Has its new width at once and is only uncovered, so that nothing in it wraps or slides. */}
            <div className={cn('h-full', isRail ? 'w-13' : 'w-64')}>{sidebar}</div>
          </aside>
        ) : (
          <Sheet open={open} onOpenChange={setDrawerOpen}>
            <SheetContent
              side="left"
              aria-describedby={undefined}
              onClick={(event) => {
                // Following a link is the end of using the menu.
                if (event.target instanceof Element && event.target.closest('a')) setDrawerOpen(false);
              }}
            >
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              {sidebar}
            </SheetContent>
          </Sheet>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {topBar}
          <main
            id="content"
            tabIndex={-1}
            className={cn(
              'flex-1 outline-none',
              fill
                ? 'flex min-h-0 flex-col'
                : 'px-gutter pt-6 pb-[calc(--spacing(6)+env(safe-area-inset-bottom))] md:py-8',
            )}
          >
            <ActionBarContext value={wide ? null : actionBar}>{children}</ActionBarContext>
          </main>
          {!wide && !fill && (
            <section
              aria-label="Main action"
              ref={setActionBar}
              className="sticky bottom-0 z-(--z-sticky) border-t border-border bg-background px-gutter pt-3 pb-[calc(--spacing(3)+env(safe-area-inset-bottom))] empty:hidden [&>*]:w-full"
            />
          )}
        </div>
      </div>
    </SidebarContext>
  );
}

export interface SidebarProps {
  /** The logo, normally as a link, in line with the TopBar. */
  brand?: ReactNode;
  /** NavItems. */
  children: ReactNode;
  /** Names the navigation landmark. */
  navigationLabel?: string;
}

/** Logo and links. An app with more in its sidebar puts NavItems in one of its own. */
export function Sidebar({ brand, children, navigationLabel = 'Main' }: SidebarProps) {
  return (
    <div className="flex h-full flex-col">
      {/* Room on the right for the close button of the sheet. */}
      {brand && <div className="flex h-14 shrink-0 items-center px-4 max-md:pr-12">{brand}</div>}
      <nav aria-label={navigationLabel} className="flex-1 overflow-y-auto p-2">
        <ul className="grid gap-0.5">{children}</ul>
      </nav>
    </div>
  );
}

export interface NavItemProps extends ComponentPropsWithoutRef<'a'> {
  icon?: LucideIcon;
  /** Not needed for a router link that sets `aria-current="page"` itself. */
  active?: boolean;
  /** For example a count. */
  badge?: ReactNode;
  /** Renders the single child, normally a router link. */
  asChild?: boolean;
}

export const NavItem = forwardRef<HTMLAnchorElement, NavItemProps>(function NavItem(
  { icon: Icon, active = false, badge, asChild = false, className, children, ...props },
  ref,
) {
  const Element = asChild ? Slot.Root : 'a';
  return (
    <li>
      <Element
        ref={ref}
        {...(active && { 'aria-current': 'page' as const })}
        className={cn(
          'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left pointer-coarse:h-11 text-sm font-medium text-muted-foreground',
          'transition-colors hover:bg-accent hover:text-accent-foreground active:bg-accent',
          'aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground',
          'aria-[current=page]:[&>svg]:text-brand',
          className,
        )}
        {...props}
      >
        {Icon && <Icon aria-hidden className="size-4 shrink-0" />}
        <Slot.Slottable>{children}</Slot.Slottable>
        {badge && <span className="ml-auto text-xs tabular-nums">{badge}</span>}
      </Element>
    </li>
  );
});

/** Opens the drawer. Nothing where the sidebar stands beside the page. TopBar has one. */
export function NavigationButton({ className }: { className?: string }) {
  const sidebar = useSidebar();
  if (!sidebar || sidebar.wide) return null;
  return (
    <IconButton
      label="Open navigation"
      className={className}
      onClick={() => {
        sidebar.setDrawerOpen(true);
      }}
    >
      <Menu aria-hidden />
    </IconButton>
  );
}

export interface TopBarProps {
  /** The way back, first on the left. The button of the navigation then moves to the actions. */
  back?: ReactNode;
  /** For example a Breadcrumb. */
  children?: ReactNode;
  /** On the right, for example a ThemeToggle. */
  actions?: ReactNode;
  /** Only where it is needed to open the sidebar. */
  narrowOnly?: boolean;
}

export function TopBar({ back, children, actions, narrowOnly = false }: TopBarProps) {
  const sidebar = useSidebar();
  if (narrowOnly && sidebar?.wide) return null;
  return (
    <header className="sticky top-0 z-(--z-sticky) flex h-[calc(--spacing(14)+env(safe-area-inset-top))] shrink-0 items-center gap-3 border-b border-border bg-background px-gutter pt-safe-top max-md:gap-1 max-md:px-2">
      {back ?? <NavigationButton />}
      <div className="min-w-0 flex-1">{children}</div>
      <div className="flex items-center gap-1">
        {actions}
        {back && <NavigationButton />}
      </div>
      <ScrollEdge ofBar />
    </header>
  );
}

const THEMES: { value: Theme; label: string; icon: LucideIcon }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

/** The choice of a theme, for any menu. The menu stays open, so that people see what they chose. */
export function ThemeMenuItems() {
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenuRadioGroup
      aria-label="Theme"
      value={theme}
      onValueChange={(value) => {
        const next = THEMES.find((option) => option.value === value);
        if (next) setTheme(next.value);
      }}
    >
      {THEMES.map(({ value, label, icon: Icon }) => (
        <DropdownMenuRadioItem
          key={value}
          value={value}
          onSelect={(event) => {
            event.preventDefault();
          }}
        >
          <Icon aria-hidden />
          {label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

export function ThemeToggle() {
  const { resolvedTheme } = useTheme();
  const CurrentIcon = resolvedTheme === 'dark' ? Moon : Sun;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="Change theme">
          <CurrentIcon aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <ThemeMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
