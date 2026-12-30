import { createContext, type ReactNode, useContext } from 'react';
import { type ApiClient, createApiClient, sessionPath } from './api/client.ts';
import { type WorkspaceUrls, workspaceUrls } from './api/workspace.ts';

/** The part of EventSource the event stream uses, so that tests and the demo can stand in for it. */
export interface EventStream {
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  close: () => void;
  readonly readyState: number;
}

/** The part of WebSocket that a terminal uses. */
export interface AccessSocket {
  binaryType: BinaryType;
  readonly readyState: number;
  addEventListener: (type: 'message' | 'close', listener: (event: Event) => void) => void;
  send: (data: string | Uint8Array<ArrayBuffer>) => void;
  close: (code?: number) => void;
}

/** Everything that talks to the outside. Passed in, so that nothing in the app is a hidden global. */
export interface Services {
  api: ApiClient;
  openEventStream: (url: string) => EventStream;
  /** Where a page gets an image that was sent in a session. */
  imageUrl: (org: string, sessionId: string, attachmentId: string) => string;
  /** Where the browser gets a file of the machine or an artifact from. */
  workspaceUrls: WorkspaceUrls;
  /** `path`: on this site. */
  openAccessSocket: (path: string) => AccessSocket;
  /** Leaves the page for the sign-in, which comes back to `returnTo`, a path on this site. */
  signIn: (returnTo: string) => void;
  /** Leaves the page for an address of another system. */
  leaveTo: (address: string) => void;
  /** True when a mock backend in the browser answers instead of the API. */
  demo: boolean;
}

export const currentPath = () => `${location.pathname}${location.search}${location.hash}`;

export function createServices(): Services {
  let leaving = false;
  // Somebody who goes back from the sign-in can get this page as it was, and may want to try again.
  window.addEventListener('pageshow', ({ persisted }) => {
    if (persisted) leaving = false;
  });
  const signIn = (returnTo: string) => {
    // Several requests can fail at once; one redirect is enough.
    if (leaving) return;
    leaving = true;
    location.assign(`/auth/login?${new URLSearchParams({ returnTo }).toString()}`);
  };
  return {
    api: createApiClient({
      fetch: (url, init) => fetch(url, init),
      onUnauthenticated: () => {
        signIn(currentPath());
      },
    }),
    imageUrl: (org, sessionId, attachmentId) => `${sessionPath(org, sessionId)}/attachments/${attachmentId}`,
    workspaceUrls,
    openEventStream: (url) => new EventSource(url, { withCredentials: true }),
    openAccessSocket: (path) => {
      const url = new URL(path, location.href);
      url.protocol = url.protocol.replace('http', 'ws');
      return new WebSocket(url);
    },
    signIn,
    leaveTo: (address) => {
      location.assign(address);
    },
    demo: false,
  };
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({ services, children }: { services: Services; children: ReactNode }) {
  return <ServicesContext value={services}>{children}</ServicesContext>;
}

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices must be used inside ServicesProvider');
  return services;
}
