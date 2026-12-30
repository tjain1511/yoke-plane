import type { Session } from '@yoke/contracts';
import { BusyMark, Button, cn, IconButton, LoadingLine, StatusText, Tooltip } from '@yoke/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCw, Search, X } from 'lucide-react';
import {
  lazy,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { queryKeys } from '../../api/queries.ts';
import { useOrg } from '../shell/org-context.ts';
import type { Latency, TerminalState } from './terminal-link.ts';
import { TerminalMenu } from './terminal-menu.tsx';
import { useTerminalPreferences } from './terminal-preferences.ts';
import type { Matches, ScreenHandle, ScreenKey } from './terminal-screen.tsx';
import { TerminalSearch } from './terminal-search.tsx';
import { useTerminalConnection } from './use-terminal-connection.ts';

const TerminalScreen = lazy(() => import('./terminal-screen.tsx'));

/** Of the height that the page leaves for the conversation and the terminal, in percent. */
const HEIGHT = { smallest: 20, usual: 45, largest: 80, step: 5 };
const inRange = (height: number) => Math.min(HEIGHT.largest, Math.max(HEIGHT.smallest, height));

interface TerminalPanelProps {
  org: string;
  session: Session;
  /** Typed as soon as there is a shell. Another object is typed again, also when it says the same. */
  start?: { text: string } | null;
  onClose: () => void;
}

/** A shell on the machine of the session, under the conversation. On a phone it takes the place of it. */
export function TerminalPanel({ org, session, start = null, onClose }: TerminalPanelProps) {
  const queryClient = useQueryClient();
  const [height, setHeight] = useState(HEIGHT.usual);
  const panel = useRef<HTMLElement>(null);
  const screen = useRef<ScreenHandle>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const { me } = useOrg();
  const [preferences, changePreferences] = useTerminalPreferences(me.user.id);
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<Matches | null>(null);
  const [control, setControl] = useState(false);
  /** What the shell said before the emulator was loaded. Null from then on. */
  const early = useRef<[Uint8Array, () => void][] | null>([]);
  const { state, latency, type, resize, reconnect } = useTerminalConnection(
    org,
    session.id,
    useCallback((data: Uint8Array, drawn: () => void) => {
      if (early.current) early.current.push([data, drawn]);
      else screen.current?.write(data, drawn);
    }, []),
  );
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
  }, [start, state.status, type]);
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
    if (panel.current?.contains(document.activeElement)) again.current?.focus();
  }, [ended, org, queryClient, session.id]);

  return (
    <section
      ref={panel}
      aria-label="Terminal"
      className="flex min-h-0 shrink-0 flex-col border-t border-border bg-background animate-rise-in max-md:animate-slide-in-bottom max-md:absolute max-md:inset-0 max-md:h-full! max-md:border-t-0 max-md:pb-safe-bottom"
      style={{ height: `${String(height)}%` }}
    >
      <ResizeHandle height={height} onChange={setHeight} />
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-gutter py-1 max-md:px-3">
        <h2 className="text-sm font-medium">Terminal</h2>
        <Status state={state} />
        {state.status === 'connected' && latency && <Distance latency={latency} />}
        <p className="ml-auto text-xs text-muted-foreground max-md:sr-only">
          <kbd className="font-mono">F6</kbd> leaves the terminal
        </p>
        <div className="flex items-center gap-1 max-md:ml-auto">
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
            screen={screen}
            onSearch={() => {
              setSearching(true);
            }}
          />
          <IconButton ref={closeButton} label="Close the terminal" className="size-7" onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        </div>
      </div>
      {searching && (
        <TerminalSearch
          matches={matches}
          onSearch={(text, direction) => {
            if (text === '') setMatches(null);
            screen.current?.search(text, direction);
          }}
          onClose={() => {
            setSearching(false);
            setMatches(null);
            screen.current?.endSearch();
            screen.current?.focus();
          }}
        />
      )}
      {state.status === 'ended' && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-muted px-gutter py-2 max-md:px-3">
          <div role="alert" className="text-sm">
            <p className="font-medium">{state.title}</p>
            <p className="text-muted-foreground">{state.explanation}</p>
          </div>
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
        </div>
      )}
      {state.status !== 'ended' && (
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
            ref={screen}
            preferences={preferences}
            onReady={() => {
              const waiting = early.current ?? [];
              early.current = null;
              for (const [data, drawn] of waiting) screen.current?.write(data, drawn);
              if (latency) screen.current?.measured(latency.totalMs);
            }}
            onType={type}
            onResize={resize}
            onLeave={() => closeButton.current?.focus()}
            onSearch={() => {
              setSearching(true);
            }}
            onMatches={setMatches}
            onControlUsed={() => {
              setControl(false);
            }}
          />
        </Suspense>
      </div>
    </section>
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
  const look = 'min-w-9 flex-1 px-1 font-mono pointer-coarse:text-xs';
  // The terminal keeps the focus, and with it the keyboard stays on the screen.
  const keepFocus = (event: MouseEvent) => {
    event.preventDefault();
  };
  return (
    <div
      role="group"
      aria-label="Keys"
      className="flex shrink-0 gap-1 border-b border-border px-3 py-1 pointer-fine:hidden"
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

function Status({ state }: { state: TerminalState }) {
  const text = {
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
          'cursor-default rounded-sm text-xs tabular-nums pointer-coarse:min-h-10 pointer-coarse:min-w-10',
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
