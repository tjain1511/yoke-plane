import { ChevronRight, type LucideIcon, Search } from 'lucide-react';
import { Slot } from 'radix-ui';
import { createContext, type ReactNode, useCallback, useContext, useId, useRef } from 'react';
import { boxClassName } from '../lib/box.ts';
import { cn } from '../lib/cn.ts';
import { useMediaQuery } from '../lib/use-media-query.ts';
import { useSidebar } from './app-shell.tsx';
import { Input } from './input.tsx';
import { TakeFocusContext } from './page.tsx';

/** From these widths on the navigation has room beside a page, next to a full sidebar or a rail. */
const BESIDE_SIDEBAR = '(min-width: 76rem)';
const BESIDE_RAIL = '(min-width: 64rem)';

/** Whether the navigation of the settings stands beside the page. Otherwise it is a page of its own. */
export function useWideSettings(): boolean {
  const collapsed = useSidebar()?.collapsed === true;
  return useMediaQuery(collapsed ? BESIDE_RAIL : BESIDE_SIDEBAR);
}

const isWriting = (element: Element | null) =>
  element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;

export interface SettingsShellProps {
  /** A SettingsNav. Only shown beside the page; a narrow window has it on the first page. */
  navigation: ReactNode;
  /** One level up. Null on the first page, and where a TopBar has it. */
  back?: ReactNode;
  /** The address of the page. When it changes, the heading of the new page takes the focus. */
  path: string;
  /** Whether the settings were opened by following a link, so that the first page takes it too. */
  arrived?: boolean;
  children: ReactNode;
}

/** Navigation and page side by side, or one after the other where there is no room for both. */
export function SettingsShell({ navigation, back, path, arrived = false, children }: SettingsShellProps) {
  const wide = useWideSettings();
  const content = useRef<HTMLDivElement>(null);
  const seen = useRef(arrived ? null : path);
  const takeFocus = useCallback(() => {
    if (seen.current === path) return false;
    seen.current = path;
    // Nobody is interrupted who writes on the page already.
    const { activeElement } = document;
    return !(content.current?.contains(activeElement) && isWriting(activeElement));
  }, [path]);
  return (
    <TakeFocusContext value={takeFocus}>
      <div className={cn('grid grid-cols-1', wide && 'grid-cols-[13rem_minmax(0,1fr)] items-start gap-10')}>
        {wide && (
          <div className="sticky top-7 -ml-3.5 max-h-[calc(100dvh---spacing(14))] overflow-y-auto p-1">
            {navigation}
          </div>
        )}
        <div key="page" ref={content} className="min-w-0">
          {back && <div className="mb-2">{back}</div>}
          <div className="pages">{children}</div>
        </div>
      </div>
    </TakeFocusContext>
  );
}

/** Whether entries are tiles with an icon and a description, or short lines. */
const TilesContext = createContext(false);

export interface SettingsNavProps {
  /** Names the navigation landmark. */
  label: string;
  /** The search field. */
  search?: ReactNode;
  /** SettingsNavGroups. */
  children: ReactNode;
  /** `list` beside a page, `tiles` as a page of its own. */
  variant?: 'list' | 'tiles';
}

export function SettingsNav({ label, search, children, variant = 'list' }: SettingsNavProps) {
  return (
    <nav aria-label={label} className={cn('grid grid-cols-1', variant === 'tiles' ? 'gap-6' : 'gap-5')}>
      {search}
      <TilesContext value={variant === 'tiles'}>{children}</TilesContext>
    </nav>
  );
}

export interface SettingsNavGroupProps {
  /** Left out for entries that belong to no group. */
  title?: string;
  /** SettingsNavItems. */
  children: ReactNode;
}

export function SettingsNavGroup({ title, children }: SettingsNavGroupProps) {
  const id = useId();
  const tiles = useContext(TilesContext);
  return (
    <div className={cn('grid grid-cols-1', tiles ? 'gap-2' : 'gap-1')}>
      {title !== undefined && (
        <p id={id} className={cn('text-xs font-medium text-muted-foreground', tiles ? 'px-1' : 'px-2.5')}>
          {title}
        </p>
      )}
      <ul
        {...(title !== undefined && { 'aria-labelledby': id })}
        className={cn(
          'grid grid-cols-1',
          tiles ? [boxClassName, 'divide-y divide-border overflow-hidden'] : 'gap-0.5',
        )}
      >
        {children}
      </ul>
    </div>
  );
}

export interface SettingsNavItemProps {
  icon: LucideIcon;
  /** What is inside. Only in tiles. */
  description?: string;
  /** A router link with the name of the page. The one with `aria-current="page"` is marked. */
  children: ReactNode;
}

export function SettingsNavItem({ icon: Icon, description, children }: SettingsNavItemProps) {
  const tiles = useContext(TilesContext);
  const id = useId();
  if (!tiles) {
    return (
      <li>
        <Slot.Root
          className={cn(
            'flex min-h-8 w-full items-center rounded-md px-2.5 py-1 text-sm font-medium text-muted-foreground pointer-coarse:min-h-11',
            'transition-colors hover:bg-accent hover:text-accent-foreground active:bg-accent',
            'aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground',
          )}
        >
          {children}
        </Slot.Root>
      </li>
    );
  }
  return (
    <li className="relative flex min-h-14 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/50 has-[a:active]:bg-muted">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <Slot.Root
          className="rounded-sm text-sm font-medium after:absolute after:inset-0"
          {...(description !== undefined && { 'aria-describedby': id })}
        >
          {children}
        </Slot.Root>
        {description !== undefined && (
          <span id={id} className="text-xs text-muted-foreground">
            {description}
          </span>
        )}
      </div>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </li>
  );
}

export interface SettingsSearchProps {
  /** Names the field, and stands in it while it is empty. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Enter opens the first thing that was found. */
  onEnter: () => void;
  onFocus?: () => void;
}

export function SettingsSearch({ label, value, onChange, onEnter, onFocus }: SettingsSearchProps) {
  return (
    <div className="relative">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        className="pl-9"
        value={value}
        onFocus={onFocus}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value !== '') {
            event.preventDefault();
            onChange('');
          }
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onEnter();
        }}
      />
    </div>
  );
}
