import { useCallback, useEffect, useRef, useState } from 'react';
import { useServices } from '../../services.tsx';
import { type Latency, TerminalLink, type TerminalState } from './terminal-link.ts';

export interface TerminalConnection {
  state: TerminalState;
  latency: Latency | null;
  /** What was typed. Ignored while there is no shell. */
  type: (text: string) => void;
  resize: (size: { cols: number; rows: number }) => void;
  /** Opens a new terminal in place of one that ended. */
  reconnect: () => void;
}

/** One terminal at a time: asks for access, opens the socket and says why it ended. */
export function useTerminalConnection(
  org: string,
  sessionId: string,
  onOutput: (data: Uint8Array, drawn: () => void) => void,
): TerminalConnection {
  const { api, openAccessSocket } = useServices();
  const [state, setState] = useState<TerminalState>({ status: 'connecting' });
  const [latency, setLatency] = useState<Latency | null>(null);
  const [attempt, setAttempt] = useState(0);
  const link = useRef<TerminalLink | null>(null);
  const size = useRef<{ cols: number; rows: number } | null>(null);
  const output = useRef(onOutput);
  useEffect(() => {
    output.current = onOutput;
  }, [onOutput]);

  useEffect(() => {
    let left = false;
    const own = new TerminalLink({
      open: () => api.openAccess(org, sessionId, { kind: 'terminal' }),
      openSocket: openAccessSocket,
      endReason: async (grantId) => (await api.accessGrant(org, sessionId, grantId)).endReason,
      abandon: (grantId) => {
        api.endAccess(org, sessionId, grantId).catch(() => undefined);
      },
      onOutput: (data, drawn) => {
        output.current(data, drawn);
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
      own.close();
      if (link.current === own) link.current = null;
    };
  }, [api, openAccessSocket, org, sessionId, attempt]);

  return {
    state,
    latency,
    type: useCallback((text) => link.current?.type(text), []),
    resize: useCallback((next) => {
      size.current = next;
      link.current?.resize(next);
    }, []),
    reconnect: useCallback(() => {
      setState({ status: 'connecting' });
      setAttempt((count) => count + 1);
    }, []),
  };
}
