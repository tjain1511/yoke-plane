import type { Session } from '@yoke/contracts';
import { BusyMark, Button, cn, IconButton, LoadingLine, StatusText, Tooltip } from '@yoke/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Plus, RotateCw, Search, X } from 'lucide-react';
import {
  type KeyboardEvent,
  lazy,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { queryKeys } from '../../api/queries.ts';
import { useMachinePower } from '../machine/machine-power.ts';
import { progressOf, WakeAction } from '../machine/wake-action.tsx';
import { useOrg } from '../shell/org-context.ts';
import { MOST_TABS, type OpenTerminals, type TerminalTab } from './kept-terminals.ts';
import type { KeptTerminal, Latency } from './terminal-link.ts';
import { TerminalMenu } from './terminal-menu.tsx';
import { type TerminalPreferences, useTerminalPreferences } from './terminal-preferences.ts';
import type { Matches, ScreenHandle, ScreenKey } from './terminal-screen.tsx';
import { TerminalSearch } from './terminal-search.tsx';
import { type ConnectionState, useTerminalConnection } from './use-terminal-connection.ts';

const TerminalScreen = lazy(() => import('./terminal-screen.tsx'));

/** Of the height that the page leaves for the conversation and the terminal, in percent. */
const HEIGHT = { smallest: 20, usual: 45, largest: 80, step: 5 };
const inRange = (height: number) => Math.min(HEIGHT.largest, Math.max(HEIGHT.smallest, height));

interface TerminalPanelProps {
  org: string;
  session: Session;
  terminals: OpenTerminals;
  /** Typed in the terminal in front as soon as it has a shell. */
  start?: { text: string } | null;
  onStarted?: () => void;
}

interface Report {
  state: ConnectionState;
  latency: Latency | null;
}

/** Shells on the machine of the session, under the conversation. On a phone they take the place of it. */
export function TerminalPanel({ org, session, terminals, start = null, onStarted }: TerminalPanelProps) {
  const { tabs, active } = terminals;
  const [height, setHeight] = useState(HEIGHT.usual);
  const screens = useRef(new Map<number, ScreenHandle>());
  const closeButton = useRef<HTMLButtonElement>(null);
  const { me } = useOrg();
  const [preferences, changePreferences] = useTerminalPreferences(me.user.id);
  const [reports, setReports] = useState<ReadonlyMap<number, Report>>(new Map());
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<Matches | null>(null);
  /** Those whose shells end when they go away. The others only leave the page. */
  const closed = useRef(new Set<number>());
  const tabId = useId();
  // For the menu, which works on the terminal in front.
  const front = useRef<ScreenHandle>(null);
  useEffect(() => {
    front.current = screens.current.get(active) ?? null;
  });
  const report = reports.get(active);

  const endSearch = () => {
    setSearching(false);
    setMatches(null);
    front.current?.endSearch();
  };
  const select = (number: number) => {
    if (searching) endSearch();
    terminals.select(number);
  };
  const close = (number: number) => {
    closed.current.add(number);
    if (searching && number === active) endSearch();
    terminals.remove(number);
  };

  const closeAll = () => {
    for (const { number } of tabs) closed.current.add(number);
    terminals.removeAll();
  };

  return (
    <section
      aria-label="Terminal"
      className="flex min-h-0 shrink-0 flex-col border-t border-border bg-background animate-rise-in max-md:animate-slide-in-bottom max-md:absolute max-md:inset-0 max-md:h-full! max-md:border-t-0 max-md:pb-safe-bottom"
      style={{ height: `${String(height)}%` }}
    >
      <ResizeHandle height={height} onChange={setHeight} />
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-gutter py-1 max-md:gap-2 max-md:px-3">
        <h2 className={cn('text-sm font-medium', tabs.length > 1 && 'sr-only')}>Terminal</h2>
        <div className="flex min-w-0 items-center gap-1">
          {tabs.length > 1 && <TabStrip {...{ tabs, active, tabId }} onSelect={select} onClose={close} />}
          <IconButton
            label="New terminal"
            className="size-7 shrink-0"
            disabled={tabs.length >= MOST_TABS}
            onClick={() => {
              if (searching) endSearch();
              terminals.add();
            }}
          >
            <Plus aria-hidden />
          </IconButton>
        </div>
        {report && <Status state={report.state} />}
        {report?.state.status === 'connected' && report.latency && <Distance latency={report.latency} />}
        <p className="ml-auto text-xs whitespace-nowrap text-muted-foreground max-lg:sr-only">
          <kbd className="font-mono">F6</kbd> leaves the terminal
        </p>
        <div className="flex shrink-0 items-center gap-1 max-lg:ml-auto">
          <IconButton
            label="Search in the terminal"
            aria-expanded={searching}
            className="size-7"
            onClick={() => {
              setSearching(true);
            }}
          >
            <Search aria-hidden />
          </IconButton>
          <TerminalMenu
            preferences={preferences}
            onChange={changePreferences}
            screen={front}
            onSearch={() => {
              setSearching(true);
            }}
          />
          <IconButton
            ref={closeButton}
            label={tabs.length > 1 ? 'Close all terminals' : 'Close the terminal'}
            className="size-7"
            onClick={closeAll}
          >
            <X aria-hidden />
          </IconButton>
        </div>
      </div>
      {searching && (
        <TerminalSearch
          matches={matches}
          onSearch={(text, direction) => {
            if (text === '') setMatches(null);
            front.current?.search(text, direction);
          }}
          onClose={() => {
            endSearch();
            front.current?.focus();
          }}
        />
      )}
      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => (
          <TerminalView
            key={tab.number}
            id={`${tabId}-${String(tab.number)}`}
            labelledBy={tabs.length > 1 ? `${tabId}-tab-${String(tab.number)}` : undefined}
            org={org}
            session={session}
            tab={tab}
            isActive={tab.number === active}
            start={tab.number === active ? start : null}
            onStarted={onStarted}
            preferences={preferences}
            isClosed={() => closed.current.has(tab.number)}
            onKept={(kept) => {
              if (!closed.current.has(tab.number)) terminals.keep(tab.number, kept);
            }}
            onScreen={(screen) => {
              if (tab.number === active) front.current = screen;
              if (screen) screens.current.set(tab.number, screen);
              else screens.current.delete(tab.number);
            }}
            onReport={(next) => {
              setReports((all) => new Map(all).set(tab.number, next));
            }}
            onLeave={() => closeButton.current?.focus()}
            onCancel={closeAll}
            onSearch={() => {
              setSearching(true);
            }}
            onMatches={setMatches}
          />
        ))}
      </div>
    </section>
  );
}

interface TabStripProps {
  tabs: readonly TerminalTab[];
  active: number;
  tabId: string;
  onSelect: (number: number) => void;
  onClose: (number: number) => void;
}

function TabStrip({ tabs, active, tabId, onSelect, onClose }: TabStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent, index: number) => {
    const to = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    const next = to === undefined ? undefined : tabs[(to + tabs.length) % tabs.length];
    if (next) {
      event.preventDefault();
      onSelect(next.number);
      document.getElementById(`${tabId}-tab-${String(next.number)}`)?.focus();
    } else if (event.key === 'Delete') {
      const [before, after] = [tabs[index - 1], tabs[index + 1]];
      const neighbour = after ?? before;
      onClose(active);
      if (neighbour) document.getElementById(`${tabId}-tab-${String(neighbour.number)}`)?.focus();
    }
  };
  return (
    <div ref={strip} className="flex min-w-0 items-center gap-1 overflow-x-auto">
      <div role="tablist" aria-label="Terminals" className="flex gap-1">
        {tabs.map(({ number }, index) => {
          const selected = number === active;
          return (
            <button
              key={number}
              type="button"
              role="tab"
              id={`${tabId}-tab-${String(number)}`}
              aria-selected={selected}
              aria-controls={`${tabId}-${String(number)}`}
              aria-keyshortcuts="Delete"
              tabIndex={selected ? 0 : -1}
              className={cn(
                'h-7 shrink-0 rounded-md px-2 text-xs whitespace-nowrap transition-colors focus-visible:-outline-offset-2 pointer-coarse:min-h-11',
                selected ? 'bg-secondary font-medium' : 'text-muted-foreground hover:bg-accent',
              )}
              // With the mouse, somebody wants to type in the terminal, which gets the focus then.
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                onSelect(number);
              }}
              onKeyDown={(event) => {
                move(event, index);
              }}
            >
              Terminal {number}
            </button>
          );
        })}
      </div>
      <IconButton
        label={`Close terminal ${String(active)}`}
        className="size-6 shrink-0 text-muted-foreground"
        onClick={() => {
          onClose(active);
        }}
      >
        <X aria-hidden className="size-3.5" />
      </IconButton>
    </div>
  );
}

interface TerminalViewProps {
  id: string;
  /** Its tab, if there are any. */
  labelledBy: string | undefined;
  org: string;
  session: Session;
  tab: TerminalTab;
  isActive: boolean;
  start: { text: string } | null;
  onStarted: (() => void) | undefined;
  preferences: TerminalPreferences;
  isClosed: () => boolean;
  onKept: (kept: KeptTerminal | null) => void;
  onScreen: (screen: ScreenHandle | null) => void;
  onReport: (report: Report) => void;
  onLeave: () => void;
  /** Waits for the machine no longer. */
  onCancel: () => void;
  onSearch: () => void;
  onMatches: (matches: Matches) => void;
}

/** One shell. Behind the others it goes on, at the same size. */
function TerminalView(props: TerminalViewProps) {
  const { id, labelledBy, org, session, tab, isActive, start, onStarted, preferences } = props;
  const { isClosed, onKept, onScreen, onReport, onLeave, onCancel, onSearch, onMatches } = props;
  const power = useMachinePower();
  // Without the machine another try would only fail.
  const isOff = power !== null && power.need !== 'nothing' && power.need !== null;
  const queryClient = useQueryClient();
  const place = useRef<HTMLDivElement>(null);
  const screen = useRef<ScreenHandle>(null);
  const again = useRef<HTMLButtonElement>(null);
  const [control, setControl] = useState(false);
  /** What the shell said before the emulator was loaded. Null from then on. */
  const early = useRef<[Uint8Array, () => void][] | null>([]);
  const { state, latency, type, resize, reconnect } = useTerminalConnection({
    org,
    sessionId: session.id,
    ready: session.machine?.status === 'running',
    kept: tab.kept,
    onKept,
    isClosed,
    onOutput: (data, drawn) => {
      if (early.current) early.current.push([data, drawn]);
      else screen.current?.write(data, drawn);
    },
  });
  const report = useRef(onReport);
  useEffect(() => {
    report.current = onReport;
  });
  useEffect(() => {
    report.current({ state, latency });
    // By its status: the state of a wait is a new object each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status, latency]);
  useEffect(() => {
    if (latency) screen.current?.measured(latency.totalMs);
  }, [latency]);
  useEffect(() => {
    screen.current?.stall(state.status !== 'connected');
  }, [state.status]);
  const typed = useRef<{ text: string } | null>(null);
  useEffect(() => {
    if (state.status !== 'connected' || !start || typed.current === start) return;
    typed.current = start;
    type(start.text);
    screen.current?.focus();
    onStarted?.();
  }, [start, state.status, type, onStarted]);
  const wasActive = useRef(isActive);
  useEffect(() => {
    // Somebody who goes through the tabs with the keyboard stays there.
    const inTabs = document.activeElement?.getAttribute('role') === 'tab';
    if (isActive && !wasActive.current && !inTabs) screen.current?.focus();
    wasActive.current = isActive;
  }, [isActive]);
  const holdControl = (held: boolean) => {
    setControl(held);
    screen.current?.holdControl(held);
  };

  const ended = state.status === 'ended';
  useEffect(() => {
    if (!ended) return;
    // Whether another one is possible may have changed as well.
    void queryClient.invalidateQueries({ queryKey: queryKeys.access(org, session.id) });
    // Only for somebody who was typing. Others are not pulled out of the conversation.
    if (place.current?.contains(document.activeElement)) again.current?.focus();
  }, [ended, org, queryClient, session.id]);

  return (
    <div
      ref={place}
      id={id}
      role={labelledBy === undefined ? undefined : 'tabpanel'}
      aria-labelledby={labelledBy}
      aria-hidden={isActive ? undefined : true}
      inert={!isActive}
      className={cn('absolute inset-0 flex flex-col', !isActive && 'invisible')}
    >
      {state.status === 'waiting' && <WaitingLine session={session} onCancel={onCancel} />}
      {state.status === 'ended' && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-muted px-gutter py-2 max-md:px-3">
          <div role="alert" className="text-sm">
            <p className="font-medium">{state.title}</p>
            <p className="text-muted-foreground">{state.explanation}</p>
          </div>
          {isOff && state.untilMachineRuns ? (
            <WakeAction />
          ) : (
            <Button
              ref={again}
              variant="outline"
              size="sm"
              onClick={() => {
                screen.current?.reset();
                screen.current?.focus();
                reconnect();
              }}
            >
              <RotateCw aria-hidden />
              Reconnect
            </Button>
          )}
        </div>
      )}
      {state.status !== 'ended' && state.status !== 'waiting' && (
        <TouchKeys
          onPress={(key) => {
            holdControl(false);
            screen.current?.press(key);
          }}
          control={control}
          onControl={() => {
            holdControl(!control);
          }}
        />
      )}
      <div className="min-h-0 flex-1 px-gutter py-2 max-md:px-3">
        <Suspense fallback={<LoadingLine>Opening the terminal</LoadingLine>}>
          <TerminalScreen
            ref={(handle: ScreenHandle | null) => {
              screen.current = handle;
              onScreen(handle);
            }}
            preferences={preferences}
            onReady={() => {
              const waiting = early.current ?? [];
              early.current = null;
              for (const [data, drawn] of waiting) screen.current?.write(data, drawn);
              if (latency) screen.current?.measured(latency.totalMs);
            }}
            onType={type}
            onResize={resize}
            onLeave={onLeave}
            onSearch={onSearch}
            onMatches={onMatches}
            onControlUsed={() => {
              setControl(false);
            }}
          />
        </Suspense>
      </div>
    </div>
  );
}

const COMING: ReadonlySet<string> = new Set(['requested', 'provisioning', 'booting', 'resuming']);

/** Says what the terminal waits for, and what helps. */
function WaitingLine({ session: { machine }, onCancel }: { session: Session; onCancel: () => void }) {
  const power = useMachinePower();
  const coming =
    (power && progressOf(power)) ??
    (machine !== null && COMING.has(machine.status)
      ? `The machine is ${machine.status === 'resuming' ? 'waking up' : 'starting'}`
      : null);
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-muted px-gutter py-2 text-sm max-md:px-3">
      {/* Always there, so that a screen reader hears what changes in it. */}
      <p role="status" className="flex min-w-0 items-center gap-2">
        {coming !== null && <BusyMark />}
        {coming !== null
          ? `${coming}. The terminal opens as soon as it runs.`
          : power
            ? 'The machine is not running. The terminal opens as soon as it does.'
            : 'The machine is not running. Send a message to start or wake it, and the terminal opens then.'}
      </p>
      {coming === null ? (
        <WakeAction />
      ) : (
        <Button
          variant="outline"
          size="sm"
          title="Closes the terminal. The machine still starts, and pauses by itself when nothing happens."
          onClick={onCancel}
        >
          Cancel
        </Button>
      )}
    </div>
  );
}

const KEYS: { key: ScreenKey; content?: ReactNode }[] = [
  { key: 'Esc' },
  { key: 'Tab' },
  { key: 'Ctrl+C', content: '^C' },
  { key: 'Left', content: <ArrowLeft aria-hidden /> },
  { key: 'Up', content: <ArrowUp aria-hidden /> },
  { key: 'Down', content: <ArrowDown aria-hidden /> },
  { key: 'Right', content: <ArrowRight aria-hidden /> },
];

/** A shell is hard to use without them, and the keyboard on a screen has none of them. */
function TouchKeys({
  onPress,
  control,
  onControl,
}: {
  onPress: (key: ScreenKey) => void;
  /** Ctrl goes with the next key. */
  control: boolean;
  onControl: () => void;
}) {
  const look = 'min-w-11 flex-1 px-1 font-mono pointer-coarse:text-xs';
  // The terminal keeps the focus, and with it the keyboard stays on the screen.
  const keepFocus = (event: MouseEvent) => {
    event.preventDefault();
  };
  return (
    <div
      role="group"
      aria-label="Keys"
      className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-border px-1 py-1 pointer-fine:hidden"
    >
      <Button
        variant={control ? 'default' : 'secondary'}
        size="sm"
        aria-pressed={control}
        className={look}
        onMouseDown={keepFocus}
        onClick={onControl}
      >
        Ctrl
      </Button>
      {KEYS.map(({ key, content }) => (
        <Button
          key={key}
          variant="secondary"
          size="sm"
          aria-label={key}
          className={look}
          onMouseDown={keepFocus}
          onClick={() => {
            onPress(key);
          }}
        >
          {content ?? key}
        </Button>
      ))}
    </div>
  );
}

function Status({ state }: { state: ConnectionState }) {
  const text = {
    waiting: 'Waiting for the machine',
    connecting: 'Connecting',
    connected: 'Connected',
    reconnecting: 'Reconnecting…',
    ended: 'Ended',
  }[state.status];
  const away = state.status === 'reconnecting';
  const waits = away || state.status === 'connecting';
  return (
    <span
      role="status"
      className={cn('flex items-center gap-1.5 text-xs', away ? 'text-warning' : 'text-muted-foreground')}
    >
      {waits ? (
        <>
          <BusyMark className="size-3.5" />
          <StatusText>{text}</StatusText>
        </>
      ) : (
        text
      )}
    </span>
  );
}

/** From here on somebody notices, whatever is shown before the echo. */
const FAR_MS = 200;

/** So that a slow terminal explains itself. */
function Distance({ latency: { totalMs, machineMs } }: { latency: Latency }) {
  const whole = `${String(Math.round(totalMs))} ms`;
  const parts =
    machineMs === null
      ? 'A key takes this long to the machine and back.'
      : `A key takes this long to the machine and back: ${String(Math.round(totalMs - machineMs))} ms between you and Yoke Plane, ${String(Math.round(machineMs))} ms between Yoke Plane and the machine.`;
  return (
    <Tooltip content={parts}>
      <button
        type="button"
        aria-label={`Distance: ${whole}`}
        className={cn(
          'cursor-default rounded-sm text-xs tabular-nums pointer-coarse:min-h-11 pointer-coarse:min-w-11',
          totalMs >= FAR_MS ? 'text-warning' : 'text-muted-foreground',
        )}
      >
        {whole}
      </button>
    </Tooltip>
  );
}

/** Changes the height by dragging, or with the arrow keys. */
function ResizeHandle({ height, onChange }: { height: number; onChange: (height: number) => void }) {
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const page = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
    if (!page || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    onChange(inRange(Math.round(((page.bottom - event.clientY) / page.height) * 100)));
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Height of the terminal"
      aria-orientation="horizontal"
      aria-valuenow={height}
      aria-valuemin={HEIGHT.smallest}
      aria-valuemax={HEIGHT.largest}
      className="-mt-1 h-2 shrink-0 cursor-row-resize max-md:hidden pointer-coarse:-mt-3 pointer-coarse:h-6 touch-none hover:bg-accent focus-visible:-outline-offset-2"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={drag}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        onChange(inRange(height + (event.key === 'ArrowUp' ? HEIGHT.step : -HEIGHT.step)));
      }}
    />
  );
}
