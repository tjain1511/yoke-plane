import { useEffect, useEffectEvent } from 'react';

const isApple = () => /Mac|iPhone|iPad/.test(navigator.userAgent);

/** As printed on the keyboard of the person, for example ⌘K or Ctrl+K. */
export const commandKeys = (letter: string) => (isApple() ? `⌘${letter}` : `Ctrl+${letter}`);
export const commandAriaKeys = (letter: string) => (isApple() ? `Meta+${letter}` : `Control+${letter}`);

/** Whether the key of the shortcuts is held: Command on a Mac, where Ctrl with a letter edits text, else Ctrl. */
export const isCommand = ({ ctrlKey, metaKey }: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>) =>
  isApple() ? metaKey && !ctrlKey : ctrlKey && !metaKey;

/** Calls the handler of a letter pressed with Command on a Mac, and with Ctrl elsewhere. */
export function useCommandKeys(handlers: Record<string, () => void>) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const { key, altKey, shiftKey, repeat, defaultPrevented, target } = event;
    const handler = handlers[key.toLowerCase()];
    if (!handler || !isCommand(event) || altKey || shiftKey || repeat || defaultPrevented) return;
    // The terminal passes on every key, and an open dialog has to be answered first.
    if (target instanceof Element && target.closest('.xterm')) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    event.preventDefault();
    handler();
  });
  useEffect(() => {
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
