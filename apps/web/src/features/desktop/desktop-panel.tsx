import type { Session } from '@yoke/contracts';
import { BusyMark, Button, cn, IconButton, StatusGlyph, StatusText, toast } from '@yoke/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  Camera,
  Copy,
  Expand,
  Eye,
  Maximize,
  Minimize,
  MousePointer2,
  RotateCw,
  Scan,
  Shrink,
  X,
} from 'lucide-react';
import { lazy, type PointerEvent, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { queryKeys } from '../../api/queries.ts';
import { useMachinePower } from '../machine/machine-power.ts';
import { progressOf, WakeAction } from '../machine/wake-action.tsx';
import { DesktopKeyBar } from './desktop-key-bar.tsx';
import type { DesktopHandle, DesktopSize } from './desktop-screen.tsx';
import { STEP_TEXTS } from './desktop-texts.ts';
import { type DesktopState, useDesktopConnection } from './use-desktop-connection.ts';
import { useDesktopOffer } from './use-desktop-offer.ts';

const DesktopScreen = lazy(() => import('./desktop-screen.tsx'));

/** Of the height that the page leaves for the conversation and the desktop, in percent. */
const HEIGHT = { smallest: 25, usual: 60, largest: 85, step: 5 };
const inRange = (height: number) => Math.min(HEIGHT.largest, Math.max(HEIGHT.smallest, height));
/** From here on the pointer lags behind the hand. */
const FAR_MS = 200;

interface DesktopPanelProps {
  org: string;
  session: Session;
  onClose: () => void;
  /** Puts a picture into the next message. Null for people who cannot write one. */
  onPicture: ((picture: File) => void) | null;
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

const PANEL =
  'flex min-h-0 shrink-0 flex-col border-t border-border bg-background animate-rise-in max-md:animate-slide-in-bottom max-md:absolute max-md:inset-0 max-md:h-full! max-md:border-t-0 max-md:pb-safe-bottom';
const BAR =
  'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-gutter py-1 max-md:px-3';

/** In its place while the machine does not run. */
function DesktopAway({ session: { machine }, onClose }: DesktopPanelProps) {
  const power = useMachinePower();
  const progress = power && progressOf(power);
  const isPaused = power?.need === 'wake';
  return (
    <section aria-label="Desktop" className={PANEL} style={{ height: `${String(HEIGHT.usual)}%` }}>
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
  mayDrive,
  watchFirst,
}: DesktopPanelProps & { mayDrive: boolean; watchFirst: boolean }) {
  const queryClient = useQueryClient();
  const [height, setHeight] = useState(HEIGHT.usual);
  /** What the person chose. Before that, the setting decides. */
  const [watching, setWatching] = useState<boolean | null>(null);
  const viewOnly = !mayDrive || (watching ?? watchFirst);
  const [size, setSize] = useState<DesktopSize>('match');
  const [copied, setCopied] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const screen = useRef<DesktopHandle>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const isFull = useIsFullScreen(panel);
  const { state, latency, grant, channel, active, reconnect } = useDesktopConnection(
    org,
    session.id,
    viewOnly,
  );
  /** The connection whose first picture is there. */
  const [drawn, setDrawn] = useState<unknown>(null);
  const isShown = channel !== null && drawn === channel;
  const hasClipboard = grant?.clipboard === true && !viewOnly;

  const ended = state.status === 'ended';
  useEffect(() => {
    // Whether another one is possible may have changed as well.
    if (ended) void queryClient.invalidateQueries({ queryKey: queryKeys.access(org, session.id) });
  }, [ended, org, queryClient, session.id]);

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
    navigator.clipboard.readText().then(
      (text) => screen.current?.paste(text),
      () => {
        toast({ variant: 'destructive', title: 'Your browser does not give away its clipboard' });
      },
    );
  };

  return (
    <section ref={panel} aria-label="Desktop" className={PANEL} style={{ height: `${String(height)}%` }}>
      {!isFull && <ResizeHandle height={height} onChange={setHeight} />}
      <div className={BAR}>
        <h2 className="text-sm font-medium">Desktop</h2>
        <Status state={state} viewOnly={viewOnly} />
        {state.status === 'connected' && latency && (
          <span
            title="A key or a click takes this long to the machine and back."
            className={cn(
              'text-xs tabular-nums',
              latency.totalMs >= FAR_MS ? 'text-warning' : 'text-muted-foreground',
            )}
          >
            {Math.round(latency.totalMs)} ms
          </span>
        )}
        <p className="ml-auto text-xs text-muted-foreground max-lg:sr-only">
          <kbd className="font-mono">F6</kbd> leaves the desktop
        </p>
        <div className="flex items-center gap-1 max-lg:ml-auto">
          {mayDrive && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setWatching(!viewOnly);
              }}
            >
              {viewOnly ? <MousePointer2 aria-hidden /> : <Eye aria-hidden />}
              {viewOnly ? 'Take control' : 'Only watch'}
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
          <Sizes size={size} canMatch={!viewOnly} onChange={setSize} />
          {document.fullscreenEnabled && (
            <IconButton
              label={isFull ? 'Leave full screen' : 'Full screen'}
              className="size-7 max-md:hidden"
              onClick={() => {
                // Refused only where it is not possible, and then nothing changes.
                (isFull ? document.exitFullscreen() : panel.current?.requestFullscreen())?.catch(
                  () => undefined,
                );
              }}
            >
              {isFull ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            </IconButton>
          )}
          <IconButton ref={closeButton} label="Close the desktop" className="size-7" onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        </div>
      </div>
      {!viewOnly && (
        <p className="shrink-0 border-b border-border px-gutter py-1 text-xs text-muted-foreground max-md:px-3">
          The agent shares this desktop and its browser, with every account that you sign in to here.
        </p>
      )}
      {!viewOnly && isShown && <DesktopKeyBar screen={screen} onPaste={hasClipboard ? paste : null} />}
      <div className="relative min-h-0 flex-1 bg-muted">
        {channel && (
          <Suspense fallback={null}>
            <DesktopScreen
              ref={screen}
              channel={channel}
              viewOnly={viewOnly}
              stalled={state.status !== 'connected'}
              size={size === 'match' && viewOnly ? 'fit' : size}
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
      </div>
    </Middle>
  );
}

const Middle = ({ children }: { children: ReactNode }) => (
  <div className="absolute inset-0 grid animate-fade-in place-content-center justify-items-center gap-3 overflow-auto p-gutter text-center">
    {children}
  </div>
);

function Status({ state, viewOnly }: { state: DesktopState; viewOnly: boolean }) {
  const text = {
    connecting: 'Connecting',
    preparing: 'Getting ready',
    connected: viewOnly ? 'Watching' : 'Connected',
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

const SIZES: { size: DesktopSize; label: string; icon: ReactNode }[] = [
  { size: 'match', label: 'Desktop as large as the panel', icon: <Expand aria-hidden /> },
  { size: 'fit', label: 'Fit the picture to the panel', icon: <Shrink aria-hidden /> },
  { size: 'actual', label: 'Actual size', icon: <Scan aria-hidden /> },
];

function Sizes({
  size,
  canMatch,
  onChange,
}: {
  size: DesktopSize;
  /** Who only watches does not change it for others. */
  canMatch: boolean;
  onChange: (size: DesktopSize) => void;
}) {
  const chosen = size === 'match' && !canMatch ? 'fit' : size;
  return (
    <div role="group" aria-label="Size" className="flex items-center max-md:hidden">
      {SIZES.filter((option) => canMatch || option.size !== 'match').map((option) => (
        <IconButton
          key={option.size}
          label={option.label}
          variant={option.size === chosen ? 'secondary' : 'ghost'}
          aria-pressed={option.size === chosen}
          className="size-7"
          onClick={() => {
            onChange(option.size);
          }}
        >
          {option.icon}
        </IconButton>
      ))}
    </div>
  );
}

function useIsFullScreen(element: { current: HTMLElement | null }): boolean {
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const look = () => {
      setIsFull(document.fullscreenElement !== null && document.fullscreenElement === element.current);
    };
    document.addEventListener('fullscreenchange', look);
    return () => {
      document.removeEventListener('fullscreenchange', look);
    };
  }, [element]);
  return isFull;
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
