import { render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesktopChannel } from './desktop-channel.ts';
import DesktopScreen from './desktop-screen.tsx';

// With the real client, on a canvas that draws nothing. The other tests have a client that only remembers.

const context = new Proxy<Record<string, unknown>>(
  {},
  {
    get: (known, name: string) => known[name] ?? (() => ({ data: new Uint8ClampedArray(4) })),
    set: (known, name: string, value) => {
      known[name] = value;
      return true;
    },
  },
);
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const VERSION = [...new TextEncoder().encode('RFB 003.008\n')];
/** What the runtime says first: the version, no authentication, and that this is fine. */
const WELCOME = [...VERSION, 1, 1, 0, 0, 0, 0];
/** 4 by 2 pixels of 32 bits, called "it". */
const SERVER = [0, 4, 0, 2, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0, 0, 0, 0, 2, 105, 116];

it.each([
  ['at once', [WELCOME], false],
  ['in pieces', [WELCOME.slice(0, 5), WELCOME.slice(5, 13), WELCOME.slice(13)], true],
])('agrees with the client about everything when the machine speaks %s', async (_, pieces, isOver) => {
  const sent: number[] = [];
  const channel = new DesktopChannel((bytes) => sent.push(...bytes));
  const onReady = vi.fn();
  const drawn = vi.fn();
  // The machine speaks before the client is loaded.
  for (const piece of pieces) channel.receive(new Uint8Array(piece), drawn);
  const { container, unmount } = render(
    <StrictMode>
      <DesktopScreen
        ref={null}
        channel={channel}
        viewOnly={false}
        stalled={false}
        size="fit"
        levels={{ quality: 6, compression: 2 }}
        takesKeys
        onCopied={null}
        onActive={vi.fn()}
        onLeave={vi.fn()}
        onReady={onReady}
      />
    </StrictMode>,
  );
  // Its version, no authentication, and a desktop that is shared.
  await waitFor(() => {
    expect(sent).toEqual([...VERSION, 1, 1]);
  });
  expect(drawn).toHaveBeenCalledTimes(pieces.length);
  expect(onReady).not.toHaveBeenCalled();

  channel.receive(new Uint8Array(SERVER), drawn);
  await waitFor(() => {
    expect(onReady).toHaveBeenCalledOnce();
  });
  expect(container.querySelectorAll('canvas')).toHaveLength(1);
  expect(container.querySelector('canvas')).toMatchObject({ width: 4, height: 2 });
  const complaints = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  if (isOver) channel.close();
  unmount();
  expect(channel.readyState).toBe(3);
  expect(complaints).not.toHaveBeenCalled();
});
