import { createContext, useContext } from 'react';
import type { Pages } from '../ports/use-pages.ts';

/** What somebody wants to do over SSH. */
export type SshTarget = { type: 'editor' } | { type: 'shell' } | { type: 'port'; port: number };

export interface MachineContextValue {
  ports: Pages;
  /** Shows how to connect, and starts the editor if that is what was asked for. */
  connect: (target: SshTarget) => void;
  /** Null while it is open, or cannot be opened. */
  openDesktop: (() => void) | null;
}

/** The ways to the machine of the session that is shown. Null for people who may not use them. */
export const MachineContext = createContext<MachineContextValue | null>(null);

export const useMachine = (): MachineContextValue | null => useContext(MachineContext);
