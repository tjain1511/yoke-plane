import { createApiClient } from '../api/client.ts';
import { currentPath, type Services } from '../services.tsx';
import { createDemoBackend } from './demo-backend.ts';
import { openDemoDesktop } from './demo-desktop.ts';
import { openDemoTerminal } from './demo-terminal.ts';

const SIGNED_OUT_KEY = 'yoke-demo-signed-out';

/** Loaded only when the app was built or served with VITE_DEMO=1. */
export function createDemoServices(): Services {
  const signIn = (returnTo: string) => {
    sessionStorage.removeItem(SIGNED_OUT_KEY);
    location.assign(returnTo);
  };
  const backend = createDemoBackend(
    () => sessionStorage.getItem(SIGNED_OUT_KEY) === null,
    () => {
      sessionStorage.setItem(SIGNED_OUT_KEY, '1');
    },
    new URLSearchParams(location.search).has('video'),
  );
  return {
    api: createApiClient({
      fetch: backend.fetch,
      onUnauthenticated: () => {
        signIn(currentPath());
      },
    }),
    imageUrl: backend.imageUrl,
    workspaceUrls: backend.workspaceUrls,
    openEventStream: backend.openEventStream,
    openAccessSocket: (path) => openDemoDesktop(path) ?? openDemoTerminal(path),
    signIn,
    leaveTo: backend.leaveTo,
    demo: true,
  };
}
