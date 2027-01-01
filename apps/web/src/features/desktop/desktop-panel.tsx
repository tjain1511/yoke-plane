import type { MachineBrowser, Session } from '@yoke/contracts';
import { BusyMark, Button, cn, IconButton, StatusGlyph, StatusText, toast } from '@yoke/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Camera, Copy, Hand, Maximize, Minimize, MousePointer2, RotateCw, Undo2, X } from 'lucide-react';
import { lazy, type PointerEvent, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { queryKeys } from '../../api/queries.ts';
import { useMachinePower } from '../machine/machine-power.ts';
import { progressOf, WakeAction } from '../machine/wake-action.tsx';
import { DesktopKeyBar } from './desktop-key-bar.tsx';
import { DesktopMenu } from './desktop-menu.tsx';
import { distance, FAR_MS, pictureLevels, useDesktopPreferences } from './desktop-preferences.ts';
import type { DesktopHandle } from './desktop-screen.tsx';
import { STEP_TEXTS } from './desktop-texts.ts';
import { PasteDialog } from './paste-dialog.tsx';
import { type DesktopState, useDesktopConnection } from './use-desktop-connection.ts';
import { useDesktopOffer } from './use-desktop-offer.ts';

const DesktopScreen = lazy(() => import('./desktop-screen.tsx'));

/** Of the height that the page leaves for the conversation and the desktop, in percent. */
const HEIGHT = { smallest: 25, usual: 60, largest: 85, step: 5 };
const inRange = (height: number) => Math.min(HEIGHT.largest, Math.max(HEIGHT.smallest, height));

interface DesktopPanelProps {
  org: string;
  session: Session;
  onClose: () => void;
  /** Puts a picture into the next message. Null for people who cannot write one. */
  onPicture: ((picture: File) => void) | null;
  /** Shows it in a window of its own instead. Null: it is in one, and takes all of it. */
  onWindow: (() => void) | null;
}

/** The screen of the machine, under the conversation. On a phone it takes the place of it. */
export function DesktopPanel(props: DesktopPanelProps) {
  const offer = useDesktopOffer(props.org, props.session);
  const power = useMachinePower();
  // With the machine the desktop goes, and comes back with it.
  if (power && power.need !== 'nothing' && power.need !== null) return <DesktopAway {...props} />;
  // How it opens depends on the answer, and that is there: the button needed it.
  return offer && <OpenDesktop {...props} mayDrive={offer.mayDrive} watchFirst={offer.watchFirst} />;
}

const PANEL = 'flex min-h-0 flex-col bg-background';
const BELOW_CONVERSATION =
  'shrink-0 border-t border-border animate-rise-in max-md:animate-slide-in-bottom max-md:absolute max-md:inset-0 max-md:h-full! max-md:border-t-0 max-md:pb-safe-bottom';
const BAR =
  'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-gutter py-1 max-md:px-3';

/** In its place while the machine does not run. */
function DesktopAway({ session: { machine }, onClose }: DesktopPanelProps) {
  const power = useMachinePower();
  const progress = power && progressOf(power);
  const isPaused = power?.need === 'wake';
  return (
    <section
      aria-label="Desktop"
      className={cn(PANEL, BELOW_CONVERSATION)}
      style={{ height: `${String(HEIGHT.usual)}%` }}
    >
      <div className={BAR}>
        <h2 className="text-sm font-medium">Desktop</h2>
        <IconButton label="Close the desktop" className="ml-auto size-7" onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <div className="relative min-h-0 flex-1 bg-muted">
        <Middle>
          <StatusGlyph state={progress === null ? 'off' : 'starting'} size="md" />
          <div role="status" className="grid gap-1 text-sm">
            <p className="font-medium">
              {progress !== null ? (
                <StatusText>{progress}</StatusText>
              ) : isPaused ? (
                'The machine is paused'
              ) : machine ? (
                'The machine was shut down'
              ) : (
                'There is no machine yet'
              )}
            </p>
            <p className="text-muted-foreground">
              {progress !== null
                ? 'The desktop opens as soon as it runs.'
                : isPaused
                  ? 'Its files are kept. The desktop opens when it is awake.'
                  : 'The desktop opens when one runs.'}
            </p>
          </div>
          {progress === null ? (
            <WakeAction />
          ) : (
            <Button
              variant="outline"
              size="sm"
              title="Closes the desktop. The machine still starts, and pauses by itself when nothing happens."
              onClick={onClose}
            >
              Cancel
            </Button>
          )}
        </Middle>
      </div>
    </section>
  );
}

function OpenDesktop({
  org,
  session,
  onClose,
  onPicture,
  onWindow,
  mayDrive,
  watchFirst,
}: DesktopPanelProps & { mayDrive: boolean; watchFirst: boolean }) {
  const queryClient = useQueryClient();
  const [height, setHeight] = useState(HEIGHT.usual);
  /** What the person chose. Before that, the setting decides. */
  const [watching, setWatching] = useState<boolean | null>(null);
  const viewOnly = !mayDrive || (watching ?? watchFirst);
  /** The person took the browser from the agent. */
  const [holding, setHolding] = useState(false);
  const [preferences, prefer] = useDesktopPreferences();
  const [copied, setCopied] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const screen = useRef<DesktopHandle>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const isFull = useIsFullScreen(panel);
  const container = isFull && panel ? panel : undefined;
  const { state, latency, grant, channel, active, hold, reconnect } = useDesktopConnection(
    org,
    session.id,
    viewOnly,
  );
  /** The connection whose first picture is there. */
  const [drawn, setDrawn] = useState<unknown>(null);
  const isConnected = state.status === 'connected';
  const isShown = channel !== null && drawn === channel;
  const canUse = !viewOnly && isShown;
  const hasClipboard = grant?.clipboard === true && !viewOnly;
  /** Undefined where the agent has no browser to share, as on a machine from before there was one. */
  const browser = session.machine?.browser;
  const isFar = latency !== null && latency.totalMs >= FAR_MS;

  const ended = state.status === 'ended';
  useEffect(() => {
    // Whether another one is possible may have changed as well.
    if (ended) void queryClient.invalidateQueries({ queryKey: queryKeys.access(org, session.id) });
  }, [ended, org, queryClient, session.id]);

  // The machine forgets it with the connection, so each new one says it again.
  useEffect(() => {
    if (holding && isConnected && channel && !viewOnly) hold(true);
  }, [holding, isConnected, channel, viewOnly, hold]);
  useKeyboardLock(isFull && preferences.keys && !viewOnly);

  const handBack = () => {
    setHolding(false);
    hold(false);
  };
  const takePicture = async () => {
    const picture = await screen.current?.picture();
    if (!picture || !onPicture) return;
    const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '-');
    onPicture(new File([picture], `desktop-${time}.png`, { type: 'image/png' }));
    toast({ title: 'The picture is in your next message' });
  };
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(null);
      },
      () => {
        // Some browsers give the clipboard only to a click.
        setCopied(text);
      },
    );
  };
  const paste = () => {
    // Refused, or not possible at all, as in some browsers: then the person pastes into a field.
    Promise.resolve()
      .then(() => navigator.clipboard.readText())
      .then(
        (text) => screen.current?.paste(text),
        () => {
          setPasting(true);
        },
      );
  };

  return (
    <section
      ref={setPanel}
      aria-label="Desktop"
      className={cn(PANEL, onWindow === null ? 'flex-1 pb-safe-bottom' : BELOW_CONVERSATION)}
      style={onWindow === null ? undefined : { height: `${String(height)}%` }}
    >
      {!isFull && onWindow !== null && <ResizeHandle height={height} onChange={setHeight} />}
      <div className={BAR}>
        <h2 className="text-sm font-medium max-sm:sr-only">Desktop</h2>
        <Status state={state} viewOnly={viewOnly} holding={holding} browser={browser} />
        {isConnected && latency && (
          <span
            title="A key or a click takes this long to the machine and back."
            className={cn(
              'text-xs tabular-nums max-sm:sr-only',
              isFar ? 'text-warning' : 'text-muted-foreground',
            )}
          >
            {`${distance(latency.totalMs)} · ${String(Math.round(latency.totalMs))} ms`}
          </span>
        )}
        <p className="ml-auto text-xs text-muted-foreground max-lg:sr-only">
          <kbd className="font-mono">F6</kbd> leaves the desktop
        </p>
        <div className="flex items-center gap-1 max-lg:ml-auto">
          {mayDrive && holding && (
            <Button size="sm" disabled={!isConnected} onClick={handBack}>
              <Undo2 aria-hidden />
              Hand back
            </Button>
          )}
          {mayDrive && !holding && (viewOnly || browser) && (
            <Button
              variant="outline"
              size="sm"
              title={browser && 'The agent waits with the browser until you hand it back.'}
              onClick={() => {
                setWatching(false);
                if (browser) setHolding(true);
              }}
            >
              <MousePointer2 aria-hidden />
              Take control
            </Button>
          )}
          {copied !== null && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                copy(copied);
              }}
            >
              <Copy aria-hidden />
              Copy text
            </Button>
          )}
          {onPicture && (
            <IconButton
              label="Add a picture to your message"
              className="size-7"
              disabled={!isShown}
              onClick={() => {
                void takePicture();
              }}
            >
              <Camera aria-hidden />
            </IconButton>
          )}
          {document.fullscreenEnabled && (
            <IconButton
              label={isFull ? 'Leave full screen' : 'Full screen'}
              className="size-7 max-md:hidden"
              onClick={() => {
                // Refused only where it is not possible, and then nothing changes.
                (isFull ? document.exitFullscreen() : panel?.requestFullscreen())?.catch(() => undefined);
              }}
            >
              {isFull ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            </IconButton>
          )}
          <DesktopMenu
            container={container}
            preferences={preferences}
            onPrefer={prefer}
            viewOnly={viewOnly}
            onWatch={
              mayDrive && !viewOnly
                ? () => {
                    setHolding(false);
                    setWatching(true);
                  }
                : null
            }
            onPress={canUse ? (key, held) => screen.current?.press(key, held) : null}
            onPaste={
              canUse && hasClipboard
                ? () => {
                    setPasting(true);
                  }
                : null
            }
            onWindow={onWindow}
          />
          <IconButton ref={closeButton} label="Close the desktop" className="size-7" onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        </div>
      </div>
      {!viewOnly && (
        <p className="shrink-0 border-b border-border px-gutter py-1 text-xs text-muted-foreground max-md:px-3">
          The agent shares this desktop and its browser, with every account that you sign in to here. Some
          websites may still refuse the agent, or ask for a person, after you have signed in.
        </p>
      )}
      {browser?.asked && mayDrive && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted px-gutter py-1.5 text-sm max-md:px-3"
        >
          <Hand aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1 wrap-anywhere">
            <span className="font-medium">The agent asks: </span>
            {browser.asked.text}
          </p>
          {canUse && !holding && (
            <Button size="sm" variant="outline" disabled={!isConnected} onClick={handBack}>
              Done
            </Button>
          )}
        </div>
      )}
      {canUse && <DesktopKeyBar screen={screen} onPaste={hasClipboard ? paste : null} />}
      <div className="relative min-h-0 flex-1 bg-muted">
        {channel && (
          <Suspense fallback={null}>
            <DesktopScreen
              ref={screen}
              channel={channel}
              viewOnly={viewOnly}
              stalled={!isConnected}
              size={preferences.size === 'match' && viewOnly ? 'fit' : preferences.size}
              levels={pictureLevels(preferences.picture, isFar)}
              takesKeys={preferences.keys}
              onCopied={hasClipboard ? copy : null}
              onActive={active}
              onLeave={() => closeButton.current?.focus()}
              onReady={() => {
                setDrawn(channel);
              }}
            />
          </Suspense>
        )}
        {!isShown && <Waiting state={state} onReconnect={reconnect} />}
      </div>
      {pasting && (
        <PasteDialog
          container={container}
          onPaste={(text) => screen.current?.paste(text)}
          onClose={() => {
            setPasting(false);
          }}
        />
      )}
    </section>
  );
}

/** In the place of the picture, until there is one. */
function Waiting({ state, onReconnect }: { state: DesktopState; onReconnect: () => void }) {
  if (state.status === 'ended') {
    return (
      <Middle>
        <StatusGlyph state="off" size="md" />
        <div role="alert" className="grid gap-1 text-sm">
          <p className="font-medium">{state.title}</p>
          <p className="text-muted-foreground">{state.explanation}</p>
        </div>
        <Button variant="outline" size="sm" onClick={onReconnect}>
          <RotateCw aria-hidden />
          Open again
        </Button>
      </Middle>
    );
  }
  const isInstalling = state.status === 'preparing' && state.step === 'installing';
  const { title, explanation } =
    state.status === 'preparing'
      ? STEP_TEXTS[state.step]
      : {
          title: state.status === 'reconnecting' ? 'Connecting again' : 'Connecting to the desktop',
          explanation: null,
        };
  return (
    <Middle>
      <StatusGlyph state={isInstalling ? 'cloning' : 'starting'} size="md" />
      <div className="grid gap-1 text-sm">
        <p className="font-medium">
          <StatusText>{title}</StatusText>
        </p>
        {explanation !== null && <p className="text-muted-foreground">{explanation}</p>}
        {isInstalling && <Elapsed />}
      </div>
    </Middle>
  );
}

/** So that a wait of most of a minute does not look stuck. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const since = performance.now();
    const timer = setInterval(() => {
      setSeconds(Math.round((performance.now() - since) / 1_000));
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <p aria-hidden className="text-xs text-muted-foreground tabular-nums">
      {`${String(seconds)} s`}
    </p>
  );
}

const Middle = ({ children }: { children: ReactNode }) => (
  <div className="absolute inset-0 grid animate-fade-in place-content-center justify-items-center gap-3 overflow-auto p-gutter text-center">
    {children}
  </div>
);

function Status({
  state,
  viewOnly,
  holding,
  browser,
}: {
  state: DesktopState;
  viewOnly: boolean;
  holding: boolean;
  browser: MachineBrowser | undefined;
}) {
  const text = {
    connecting: 'Connecting',
    preparing: 'Getting ready',
    connected: holding
      ? 'You have control'
      : viewOnly
        ? browser?.held
          ? 'Watching, a person has control'
          : browser?.driving
            ? 'Watching, the agent uses the browser'
            : 'Watching'
        : browser?.driving
          ? 'The agent uses the browser'
          : 'Connected',
    reconnecting: 'Reconnecting…',
    ended: 'Ended',
  }[state.status];
  const away = state.status === 'reconnecting';
  const waits = away || state.status === 'connecting' || state.status === 'preparing';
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

function useIsFullScreen(element: HTMLElement | null): boolean {
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const look = () => {
      setIsFull(document.fullscreenElement !== null && document.fullscreenElement === element);
    };
    document.addEventListener('fullscreenchange', look);
    return () => {
      document.removeEventListener('fullscreenchange', look);
    };
  }, [element]);
  return isFull;
}

/** `Keyboard` of the browsers that can give a page in full screen the keys that they keep otherwise. */
interface LockableKeyboard {
  lock?: () => Promise<void>;
  unlock?: () => void;
}
/** Ctrl+W, Alt+Tab and the like reach the desktop then. Elsewhere the menu sends them. */
function useKeyboardLock(wanted: boolean): void {
  useEffect(() => {
    const { keyboard } = navigator as Navigator & { keyboard?: LockableKeyboard };
    if (!wanted || !keyboard?.lock) return;
    keyboard.lock().catch(() => undefined);
    return () => keyboard.unlock?.();
  }, [wanted]);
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
      aria-label="Height of the desktop"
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
