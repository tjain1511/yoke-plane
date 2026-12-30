import { useCallback, useState } from 'react';
import { z } from 'zod';
import type { KeptTerminal } from './terminal-link.ts';

/** As many as a person can tell apart. The api allows some more. */
export const MOST_TABS = 8;

const Tab = z.object({
  /** Counts up, and is its name. */
  number: z.number().int().positive(),
  /** With it the shell goes on when the page is loaded again. */
  kept: z.object({ grantId: z.string(), path: z.string(), resumeKey: z.string() }).nullable(),
});
const Terminals = z.object({
  open: z.boolean(),
  active: z.number().int(),
  tabs: z.array(Tab).max(MOST_TABS),
});
export type TerminalTab = z.infer<typeof Tab>;
type Terminals = z.infer<typeof Terminals>;

const NONE: Terminals = { open: false, active: 0, tabs: [] };

// For this tab of the browser only: a shell has one screen. The keys are of no use to another sign-in.
const storageKey = (sessionId: string) => `yoke.terminals.v1:${sessionId}`;

function read(sessionId: string): Terminals {
  try {
    return Terminals.parse(JSON.parse(sessionStorage.getItem(storageKey(sessionId)) ?? 'null'));
  } catch {
    // None yet, not readable, or storage is off.
    return NONE;
  }
}

function write(sessionId: string, terminals: Terminals): void {
  try {
    if (terminals.tabs.length === 0) sessionStorage.removeItem(storageKey(sessionId));
    else sessionStorage.setItem(storageKey(sessionId), JSON.stringify(terminals));
  } catch {
    // The terminals work, and end with the page.
  }
}

const withTab = ({ tabs }: Terminals): Terminals => {
  const number = Math.max(0, ...tabs.map((tab) => tab.number)) + 1;
  return { open: true, active: number, tabs: [...tabs, { number, kept: null }] };
};

/** The terminals of a session on this page. They outlive it, and being hidden. */
export function useTerminals(sessionId: string) {
  const [terminals, setTerminals] = useState(() => read(sessionId));
  const change = useCallback(
    (update: (before: Terminals) => Terminals) => {
      setTerminals((before) => {
        const next = update(before);
        write(sessionId, next);
        return next;
      });
    },
    [sessionId],
  );
  return {
    ...terminals,
    show: useCallback(
      (open: boolean) => {
        change((before) => (open && before.tabs.length === 0 ? withTab(before) : { ...before, open }));
      },
      [change],
    ),
    add: useCallback(() => {
      change((before) => (before.tabs.length < MOST_TABS ? withTab(before) : before));
    }, [change]),
    select: useCallback(
      (active: number) => {
        change((before) => ({ ...before, active }));
      },
      [change],
    ),
    /** The last one takes the panel with it. */
    remove: useCallback(
      (number: number) => {
        change((before) => {
          const index = before.tabs.findIndex((tab) => tab.number === number);
          const tabs = before.tabs.filter((tab) => tab.number !== number);
          const next = tabs[Math.min(index, tabs.length - 1)];
          if (!next) return NONE;
          return { ...before, tabs, active: before.active === number ? next.number : before.active };
        });
      },
      [change],
    ),
    removeAll: useCallback(() => {
      change(() => NONE);
    }, [change]),
    keep: useCallback(
      (number: number, kept: KeptTerminal | null) => {
        change((before) => ({
          ...before,
          tabs: before.tabs.map((tab) => (tab.number === number ? { ...tab, kept } : tab)),
        }));
      },
      [change],
    ),
  };
}

export type OpenTerminals = ReturnType<typeof useTerminals>;
