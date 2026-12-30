import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { focusComposer } from '../chat/focus.ts';

const isApple = () => /Mac|iPhone|iPad/.test(navigator.userAgent);

/** Alt+Shift+N: what browsers and systems leave free. With Ctrl or Command, the letters are taken. */
export const newChatKeys = () => (isApple() ? '⌥⇧N' : 'Alt+Shift+N');
export const NEW_CHAT_ARIA_KEYS = 'Alt+Shift+N';

/** Opens a new chat from every page of the organization. */
export function useNewChatShortcut(orgSlug: string, enabled: boolean) {
  const navigate = useNavigate();
  useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const { altKey, shiftKey, ctrlKey, metaKey, repeat, defaultPrevented, target } = event;
      // By position: with Option, a Mac types another character than N.
      if (event.code !== 'KeyN' || !altKey || !shiftKey || ctrlKey || metaKey || repeat) return;
      if (defaultPrevented) return;
      // The terminal passes on every key, and an open dialog has to be answered first.
      if (target instanceof Element && target.closest('.xterm')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      void navigate({ to: '/o/$orgSlug/new', params: { orgSlug } }).then(focusComposer);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [orgSlug, enabled, navigate]);
}
