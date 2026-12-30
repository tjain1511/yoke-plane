import { useNavigate } from '@tanstack/react-router';
import {
  Badge,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  menuItemClassName,
  menuLabelClassName,
  RelativeTime,
  Spinner,
} from '@yoke/ui';
import {
  Building2,
  type LucideIcon,
  MessageSquare,
  MessagesSquare,
  ScrollText,
  Search,
  Settings,
  SquarePen,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useFoundSessions } from '../../api/queries.ts';
import { useDebounced } from '../../lib/use-debounced.ts';
import { focusComposer } from '../chat/focus.ts';
import { settingsPages } from '../settings/settings-pages.ts';
import { useOrg } from './org-context.ts';
import { useSwitchTo } from './use-switch-to.ts';

/** What the API takes, see `SessionListQuery`. */
const MAX_WORDS = 200;

interface Entry {
  key: string;
  label: string;
  icon: LucideIcon;
  hint?: ReactNode;
  run: () => void;
}

/** Finds a session by its title, and leads to every page. Arrow keys move, Enter opens. */
export function SearchDialog({ onClose }: { onClose: () => void }) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const id = useId();
  const [text, setText] = useState('');
  const [active, setActive] = useState<string | null>(null);
  /** Whether something was opened. Then the focus belongs to that page and not to where it was. */
  const chosen = useRef(false);

  const words = text.trim();
  const asked = useDebounced(words);
  const found = useFoundSessions(slug, asked);
  // Between typing and the answer, the list is about other words.
  const isWaiting = words !== asked || found.isFetching;
  const sessions = (found.data?.items ?? []).map((session): Entry => ({
    key: session.id,
    label: session.title,
    icon: MessageSquare,
    hint:
      session.status === 'archived' ? (
        <Badge variant="outline">Archived</Badge>
      ) : (
        <RelativeTime value={session.lastActivityAt} className="text-xs text-muted-foreground" />
      ),
    run: () => {
      void navigate({
        to: '/o/$orgSlug/sessions/$sessionId',
        params: { orgSlug: slug, sessionId: session.id },
      });
    },
  }));
  const pages = usePageEntries().filter(({ label }) => label.toLowerCase().includes(words.toLowerCase()));
  const groups = [
    { label: asked ? 'Sessions' : 'Recent', entries: sessions },
    { label: 'Go to', entries: pages },
  ].filter(({ entries }) => entries.length > 0);
  const entries = groups.flatMap((group) => group.entries);
  const current = entries.find(({ key }) => key === active) ?? entries[0];
  const optionId = (key: string) => `${id}-${key}`;
  const currentId = current && optionId(current.key);

  useEffect(() => {
    if (currentId) document.getElementById(currentId)?.scrollIntoView({ block: 'nearest' });
  }, [currentId]);

  const open = (entry: Entry) => {
    chosen.current = true;
    onClose();
    entry.run();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Enter that ends the input of a Japanese or Chinese word chooses nothing.
    if (event.nativeEvent.isComposing || !current) return;
    const at = entries.indexOf(current);
    if (event.key === 'ArrowDown') setActive(entries[(at + 1) % entries.length]?.key ?? null);
    else if (event.key === 'ArrowUp') setActive(entries.at(at - 1)?.key ?? null);
    else if (event.key === 'Enter') open(current);
    else return;
    event.preventDefault();
  };

  const status = isWaiting
    ? ''
    : entries.length === 0
      ? 'Nothing found.'
      : asked && sessions.length === 0 && !found.isError
        ? 'No session has this in its title.'
        : '';
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className={cn(
          'flex flex-col gap-0 overflow-hidden sm:top-[12dvh] sm:max-h-[min(32rem,76dvh)] sm:max-w-xl sm:translate-y-0 sm:p-0',
          // The whole screen of a phone, so that the results do not move with their number and the keyboard.
          'max-sm:top-safe-top max-sm:max-h-none max-sm:rounded-none max-sm:border-t-0 max-sm:p-0 max-sm:pt-0 max-sm:pb-safe-bottom',
        )}
        onCloseAutoFocus={(event) => {
          if (!chosen.current) return;
          event.preventDefault();
          document.getElementById('content')?.focus();
        }}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <div className="flex h-13 shrink-0 items-center gap-3 border-b border-border pr-12 pl-4 pointer-coarse:h-14">
          {isWaiting && words ? (
            <Spinner label={null} className="shrink-0 text-muted-foreground" />
          ) : (
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          )}
          <input
            type="text"
            role="combobox"
            aria-label="Search"
            aria-expanded={entries.length > 0}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={currentId}
            placeholder="Search sessions and pages"
            autoComplete="off"
            spellCheck={false}
            maxLength={MAX_WORDS}
            value={text}
            className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground pointer-fine:sm:text-sm"
            onChange={(event) => {
              setText(event.target.value);
              setActive(null);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        {found.isError && (
          <p role="alert" className="px-4 pt-3 text-sm text-destructive">
            The sessions could not be searched. {errorMessage(found.error)}
          </p>
        )}
        <p role="status" className={cn(status && 'px-4 pt-3 pb-1 text-sm text-muted-foreground')}>
          {status}
        </p>
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label="Results"
          className="grid min-h-0 flex-1 grid-cols-1 content-start gap-2 overflow-y-auto p-2"
        >
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <p aria-hidden className={menuLabelClassName}>
                {group.label}
              </p>
              {group.entries.map((entry) => (
                // The search field has the focus and handles the keys.
                <div
                  key={entry.key}
                  id={optionId(entry.key)}
                  role="option"
                  aria-selected={entry === current}
                  {...(entry === current && { 'data-highlighted': '' })}
                  className={cn(menuItemClassName, 'h-9 cursor-pointer pointer-coarse:h-11')}
                  onPointerMove={() => {
                    setActive(entry.key);
                  }}
                  onClick={() => {
                    open(entry);
                  }}
                >
                  <entry.icon aria-hidden className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.hint}
                </div>
              ))}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Everything else that the sidebar and its menu lead to. */
function usePageEntries(): Entry[] {
  const { slug, me, access } = useOrg();
  const navigate = useNavigate();
  const switchTo = useSwitchTo();
  const params = { orgSlug: slug };
  const entries: Entry[] = [];
  if (access.createSessions) {
    entries.push({
      key: 'new',
      label: 'New chat',
      icon: SquarePen,
      run: () => {
        void navigate({ to: '/o/$orgSlug/new', params }).then(focusComposer);
      },
    });
  }
  entries.push({
    key: 'all',
    label: 'All sessions',
    icon: MessagesSquare,
    run: () => {
      void navigate({ to: '/o/$orgSlug/sessions', params });
    },
  });
  if (access.readAudit) {
    entries.push({
      key: 'audit',
      label: 'Audit',
      icon: ScrollText,
      run: () => {
        void navigate({ to: '/o/$orgSlug/audit', params });
      },
    });
  }
  for (const { to, label } of settingsPages(access)) {
    entries.push({
      key: to,
      label: label === 'Overview' ? 'Settings' : `Settings: ${label}`,
      icon: Settings,
      run: () => {
        void navigate({ to, params });
      },
    });
  }
  for (const organization of me.organizations) {
    if (organization.slug === slug) continue;
    entries.push({
      key: `organization-${organization.slug}`,
      label: `Switch to ${organization.name}`,
      icon: Building2,
      run: () => {
        switchTo(organization.slug);
      },
    });
  }
  return entries;
}
