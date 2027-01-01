import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { configure, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { workspaceUrls } from '../api/workspace.ts';
import { App } from '../app.tsx';
import { clearDrafts } from '../features/chat/drafts.ts';
import { createAppRouter } from '../router.tsx';
import { FakeAccessSocket } from './fake-access-socket.ts';
import { FakeEventStream } from './fake-event-stream.ts';
import type { FakeServer } from './fake-server.ts';

// Pages load code on demand, which takes a busy machine many seconds the first time. So a test file imports the
// pages that it opens, and no test waits for that. This is for everything else.
configure({ asyncUtilTimeout: 10_000 });

/** The whole app at one address, with everything outside it faked. */
export function renderApp(path: string, server: FakeServer) {
  // jsdom has no layout, so it leaves these out.
  window.scrollTo = () => undefined;
  Element.prototype.scrollTo = () => undefined;
  Object.assign(URL, {
    createObjectURL: () => `blob:${crypto.randomUUID()}`,
    revokeObjectURL: () => undefined,
  });
  clearDrafts();

  const streams: FakeEventStream[] = [];
  const sockets: FakeAccessSocket[] = [];
  const signIn = vi.fn<(returnTo: string) => void>();
  const leaveTo = vi.fn<(address: string) => void>();
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <App
      services={{
        api: createApiClient({
          fetch: server.fetch,
          onUnauthenticated: () => {
            signIn('unauthenticated');
          },
        }),
        imageUrl: (org, sessionId, id) => `/images/${org}/${sessionId}/${id}`,
        workspaceUrls,
        openEventStream: (url) => {
          const stream = new FakeEventStream(url);
          streams.push(stream);
          return stream;
        },
        openAccessSocket: (path) => {
          const socket = new FakeAccessSocket(path);
          sockets.push(socket);
          return socket;
        },
        signIn,
        leaveTo,
        demo: false,
      }}
      queryClient={queryClient}
      router={router}
    />,
  );
  return { ...view, user: userEvent.setup(), router, queryClient, streams, sockets, signIn, leaveTo };
}

/**
 * A dialog lets go of the page a moment after it has closed, and a message that came meanwhile hears of it
 * even later. Until then nobody can click the message.
 */
export async function untilClickable(element: Element) {
  await waitFor(() => {
    for (let at: Element | null = element; at; at = at.parentElement) {
      expect(getComputedStyle(at).pointerEvents).not.toBe('none');
    }
  });
}
