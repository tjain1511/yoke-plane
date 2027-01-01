import type { AccessEndReason, AccessGrant, DesktopStep } from '@yoke/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useServices } from '../../services.tsx';
import { type Latency, TerminalLink, type TerminalState } from '../terminal/terminal-link.ts';
import { DesktopChannel } from './desktop-channel.ts';
import { type Distance, rateDistance } from './desktop-preferences.ts';
import { DESKTOP_TEXTS } from './desktop-texts.ts';

export type DesktopState = TerminalState | { status: 'preparing'; step: DesktopStep };

export interface DesktopConnection {
  state: DesktopState;
  latency: Latency | null;
  /** What to call it. */
  distance: Distance | null;
  /** What the open desktop allows. Null until it is known. */
  grant: Pick<AccessGrant, 'viewOnly' | 'clipboard'> | null;
  /** Null while there is none. Another one is another connection. */
  channel: DesktopChannel | null;
  /** The person moved or typed, on a desktop that they use or watch. */
  active: () => void;
  /** Takes the browser from the agent, or gives it back. Only on a desktop that they use. */
  hold: (held: boolean) => void;
  reconnect: () => void;
}

/** Ends that say nothing about the person or the machine, so another grant is asked for. */
const GOES_ON: ReadonlySet<AccessEndReason | undefined> = new Set([
  'platform_unavailable',
  'expired',
  'machine_unreachable',
  undefined,
]);
const TRIES = 3;
const TRY_AGAIN_MS = 1_500;
/** The platform wants to hear it now and then. */
const ACTIVE_MS = 10_000;

/** One desktop at a time: asks for access, opens the socket, and gets both back when they are lost. */
export function useDesktopConnection(org: string, sessionId: string, viewOnly: boolean): DesktopConnection {
  const { api, openAccessSocket } = useServices();
  const [state, setState] = useState<DesktopState>({ status: 'connecting' });
  const [latency, setLatency] = useState<Latency | null>(null);
  const [distance, setDistance] = useState<Distance | null>(null);
  const [grant, setGrant] = useState<DesktopConnection['grant']>(null);
  const [channel, setChannel] = useState<DesktopChannel | null>(null);
  const [attempt, setAttempt] = useState(0);
  const tries = useRef(0);
  const link = useRef<TerminalLink | null>(null);
  const activeAt = useRef(-Infinity);

  useEffect(() => {
    let left = false;
    let wasConnected = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ownChannel = new DesktopChannel((bytes) => {
      own.send(bytes);
    });
    const own = new TerminalLink({
      open: async () => {
        const opened = await api.openAccess(org, sessionId, { kind: 'desktop', viewOnly });
        if (!left) setGrant(opened.grant);
        return opened;
      },
      openSocket: openAccessSocket,
      endReason: async (grantId) => (await api.accessGrant(org, sessionId, grantId)).endReason,
      abandon: (grantId) => {
        api.endAccess(org, sessionId, grantId).catch(() => undefined);
      },
      texts: DESKTOP_TEXTS,
      onOutput: (data, drawn) => {
        ownChannel.receive(data, drawn);
      },
      onPreparing: (step) => {
        if (!left) setState({ status: 'preparing', step });
      },
      onState: (next) => {
        if (left) return;
        if (next.status !== 'connected') {
          setLatency(null);
          setDistance(null);
        }
        if (next.status === 'connected') {
          wasConnected = true;
          setChannel(ownChannel);
        }
        if (next.status === 'ended') {
          ownChannel.close();
          setChannel(null);
          if (wasConnected) tries.current = 0;
          if (GOES_ON.has(next.reason) && (wasConnected || tries.current > 0) && tries.current < TRIES) {
            tries.current += 1;
            setState({ status: 'reconnecting' });
            retry = setTimeout(() => {
              setAttempt((count) => count + 1);
            }, TRY_AGAIN_MS * tries.current);
            return;
          }
        }
        setState(next);
      },
      onLatency: (next) => {
        if (left) return;
        setLatency(next);
        setDistance((before) => rateDistance(before, next.totalMs));
      },
    });
    link.current = own;
    activeAt.current = -Infinity;
    own.start();
    return () => {
      left = true;
      clearTimeout(retry);
      setChannel(null);
      ownChannel.close();
      own.close();
      if (link.current === own) link.current = null;
    };
  }, [api, openAccessSocket, org, sessionId, viewOnly, attempt]);

  return {
    state,
    latency,
    distance,
    grant,
    channel,
    active: useCallback(() => {
      const now = performance.now();
      if (now - activeAt.current < ACTIVE_MS) return;
      activeAt.current = now;
      link.current?.active();
    }, []),
    hold: useCallback((held: boolean) => {
      link.current?.hold(held);
    }, []),
    reconnect: useCallback(() => {
      tries.current = 0;
      setState({ status: 'connecting' });
      setAttempt((count) => count + 1);
    }, []),
  };
}
