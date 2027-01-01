import RFB from '@novnc/novnc';
import { cn } from '@yoke/ui';
import { type Ref, useEffect, useEffectEvent, useImperativeHandle, useRef } from 'react';
import type { DesktopChannel } from './desktop-channel.ts';
import type { DesktopSize, PictureLevels } from './desktop-preferences.ts';
import { type DesktopKey, KEYSYMS, keysymOf, type Modifier } from './desktop-keys.ts';

export interface DesktopHandle {
  focus: () => void;
  press: (key: DesktopKey, held: readonly Modifier[]) => void;
  type: (text: string, held: readonly Modifier[]) => void;
  /** Gives the machine a text and pastes it where the cursor is. */
  paste: (text: string) => void;
  /** What is on the screen now, or null without a picture. */
  picture: () => Promise<Blob | null>;
}

export interface DesktopScreenProps {
  ref: Ref<DesktopHandle>;
  channel: DesktopChannel;
  viewOnly: boolean;
  /** Null: the clipboards stay apart. */
  onCopied: ((text: string) => void) | null;
  /** The connection is away. Nothing that is pressed now would arrive soon. */
  stalled: boolean;
  size: DesktopSize;
  levels: PictureLevels;
  /** Without it keys stay with the page, and only the pointer works. */
  takesKeys: boolean;
  onActive: () => void;
  onLeave: () => void;
  /** The first picture is there. */
  onReady: () => void;
}

/** Down and up, unless `isDown` says one of them. */
function sendTo(rfb: RFB, key: DesktopKey, isDown?: boolean) {
  const [keysym, code] = KEYSYMS[key];
  rfb.sendKey(keysym, code, isDown);
}

/** The picture of the machine, with its keyboard and pointer. Loaded only when somebody opens a desktop. */
export default function DesktopScreen(props: DesktopScreenProps) {
  const { ref, channel, viewOnly, onCopied, stalled, size, levels, takesKeys, onActive, onLeave } = props;
  const { quality, compression } = levels;
  const place = useRef<HTMLDivElement>(null);
  const client = useRef<RFB | null>(null);
  const copied = useEffectEvent((text: string) => onCopied?.(text));
  const ready = useEffectEvent(props.onReady);

  const settle = useEffectEvent((rfb: RFB) => {
    rfb.viewOnly = viewOnly || stalled;
    rfb.scaleViewport = size !== 'actual';
    rfb.clipViewport = size === 'actual';
    rfb.dragViewport = size === 'actual' && viewOnly;
    rfb.resizeSession = size === 'match' && !viewOnly;
    rfb.qualityLevel = quality;
    rfb.compressionLevel = compression;
  });

  useEffect(() => {
    let rfb: RFB | undefined;
    let left = false;
    // Not at once: during development React runs this twice, and a client closes its channel for good.
    queueMicrotask(() => {
      if (left || !place.current) return;
      // Its types know only the socket of a browser.
      const created = new RFB(place.current, channel as unknown as WebSocket, { shared: true });
      rfb = created;
      client.current = created;
      settle(created);
      // The panel shows through where the desktop is smaller.
      created.background = 'transparent';
      created.addEventListener('clipboard', ({ detail }) => {
        copied(detail.text);
      });
      // It is over with its channel, and must not be told to end then.
      created.addEventListener('disconnect', () => {
        rfb = undefined;
      });
      created.addEventListener('connect', () => {
        created.focus({ preventScroll: true });
        ready();
      });
    });
    return () => {
      left = true;
      client.current = null;
      rfb?.disconnect();
    };
  }, [channel]);

  useEffect(() => {
    if (client.current) settle(client.current);
  }, [channel, viewOnly, stalled, size, quality, compression]);

  const withHeld = (held: readonly Modifier[], press: (rfb: RFB) => void) => {
    const rfb = client.current;
    if (!rfb) return;
    onActive();
    for (const key of held) sendTo(rfb, key, true);
    press(rfb);
    for (const key of [...held].reverse()) sendTo(rfb, key, false);
  };
  const paste = (text: string) => {
    if (text === '') return;
    client.current?.clipboardPasteFrom(text);
    // Shift+Insert pastes in terminals too, where Ctrl+V does something else.
    withHeld(['Shift'], (rfb) => {
      rfb.sendKey(0xff63, 'Insert');
    });
  };

  useImperativeHandle(ref, () => ({
    focus: () => client.current?.focus({ preventScroll: true }),
    press: (key, held) => {
      withHeld(held, (rfb) => {
        sendTo(rfb, key);
      });
    },
    type: (text, held) => {
      withHeld(held, (rfb) => {
        // Without a code the server finds the key, whatever keyboard it has.
        for (const character of text) rfb.sendKey(keysymOf(character), null);
      });
    },
    paste,
    picture: () =>
      new Promise((resolve) => {
        if (client.current) client.current.toBlob(resolve, 'image/png');
        else resolve(null);
      }),
  }));

  // Before the client, which takes every key for the machine.
  const keys = useEffectEvent((event: KeyboardEvent) => {
    onActive();
    if (event.key === 'F6') {
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'keydown') onLeave();
    } else if (!takesKeys) {
      event.stopPropagation();
    } else if (onCopied && !viewOnly && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      // The browser gives its clipboard only to a paste of its own, so it gets the keys.
      event.stopPropagation();
      if (event.type !== 'keydown') return;
      for (const [keysym, code] of [
        [0xffe3, 'ControlLeft'],
        [0xffe4, 'ControlRight'],
        [0xffeb, 'MetaLeft'],
        [0xffec, 'MetaRight'],
        [0xffe9, 'AltLeft'],
      ] as const) {
        client.current?.sendKey(keysym, code, false);
      }
    }
  });
  const pasted = useEffectEvent((event: ClipboardEvent) => {
    if (!onCopied || viewOnly || !takesKeys || !place.current?.contains(document.activeElement)) return;
    event.preventDefault();
    paste(event.clipboardData?.getData('text/plain') ?? '');
  });
  useEffect(() => {
    const element = place.current;
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      keys(event);
    };
    const onPaste = (event: ClipboardEvent) => {
      pasted(event);
    };
    element.addEventListener('keydown', onKey, true);
    element.addEventListener('keyup', onKey, true);
    document.addEventListener('paste', onPaste);
    return () => {
      element.removeEventListener('keydown', onKey, true);
      element.removeEventListener('keyup', onKey, true);
      document.removeEventListener('paste', onPaste);
    };
  }, []);

  return (
    <div
      ref={place}
      role="application"
      aria-label={viewOnly ? 'Screen of the machine, only to watch' : 'Screen of the machine'}
      className={cn('size-full overflow-hidden transition-opacity', stalled && 'opacity-60')}
      onPointerMove={onActive}
      onPointerDown={onActive}
      onWheel={onActive}
    />
  );
}
