import { useCallback, useEffect, useRef, useState } from 'react';
import { useServices } from '../../services.tsx';
import { type KeptTerminal, type Latency, TerminalLink, type TerminalState } from './terminal-link.ts';

/** `waiting`: there is no machine to connect to yet, or not at the moment. */
export type ConnectionState = TerminalState | { status: 'waiting' };

export interface TerminalConnection {
  state: ConnectionState;
  latency: Latency | null;
  /** What was typed. Ignored after the end. */
  type: (text: string) => void;
  resize: (size: { cols: number; rows: number }) => void;
  /** Opens a new terminal in place of one that ended. */
  reconnect: () => void;
}

interface TerminalConnectionOptions {
  org: string;
  sessionId: string;
  /** Whether the machine runs. Without one it waits, and connects as soon as there is one. */
  ready: boolean;
  /** A shell of this browser from before the page was loaded again, or was hidden. */
  kept: KeptTerminal | null;
  onKept: (kept: KeptTerminal | null) => void;
  /** Whether the person closed it, so that the shell ends as well. Asked when the page lets go of it. */
  isClosed: () => boolean;
  onOutput: (data: Uint8Array, drawn: () => void) => void;
}

/** One terminal at a time: asks for access, opens the socket and says why it ended. */
export function useTerminalConnection(options: TerminalConnectionOptions): TerminalConnection {
  const { org, sessionId, ready } = options;
  const { api, openAccessSocket } = useServices();
  const [state, setState] = useState<TerminalState>({ status: 'connecting' });
  const [latency, setLatency] = useState<Latency | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A short pause of the machine is not the end of a terminal, so only the start waits for it.
  const [started, setStarted] = useState(ready);
  const link = useRef<TerminalLink | null>(null);
  const size = useRef<{ cols: number; rows: number } | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const again = useCallback(() => {
    setState({ status: 'connecting' });
    setAttempt((count) => count + 1);
  }, []);
  const [wasReady, setWasReady] = useState(ready);
  if (ready !== wasReady) {
    setWasReady(ready);
    if (ready) {
      setStarted(true);
      // It ended with the machine, which is there again.
      if (state.status === 'ended' && state.untilMachineRuns) again();
    }
  }

  useEffect(() => {
    if (!started) return;
    let left = false;
    const own = new TerminalLink({
      open: () => api.openAccess(org, sessionId, { kind: 'terminal' }),
      openSocket: openAccessSocket,
      endReason: async (grantId) => (await api.accessGrant(org, sessionId, grantId)).endReason,
      abandon: (grantId) => {
        api.endAccess(org, sessionId, grantId).catch(() => undefined);
      },
      resume: latest.current.kept ?? undefined,
      onKept: (kept) => {
        latest.current.onKept(kept);
      },
      onOutput: (data, drawn) => {
        latest.current.onOutput(data, drawn);
      },
      onState: (next) => {
        if (left) return;
        setState(next);
        if (next.status !== 'connected') setLatency(null);
      },
      onLatency: (next) => {
        if (!left) setLatency(next);
      },
    });
    link.current = own;
    if (size.current) own.resize(size.current);
    own.start();
    return () => {
      left = true;
      if (latest.current.isClosed()) own.close();
      else own.detach();
      if (link.current === own) link.current = null;
    };
  }, [api, openAccessSocket, org, sessionId, attempt, started]);

  return {
    state: started ? state : { status: 'waiting' },
    latency,
    type: useCallback((text) => link.current?.type(text), []),
    resize: useCallback((next) => {
      size.current = next;
      link.current?.resize(next);
    }, []),
    reconnect: again,
  };
}
