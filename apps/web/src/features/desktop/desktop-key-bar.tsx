import { Button } from '@yoke/ui';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste, Keyboard } from 'lucide-react';
import { type MouseEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import type { DesktopKey, Modifier } from './desktop-keys.ts';
import type { DesktopHandle } from './desktop-screen.tsx';

const MODIFIERS: Modifier[] = ['Ctrl', 'Alt', 'Shift'];
const KEYS: { key: DesktopKey; content?: ReactNode }[] = [
  { key: 'Esc' },
  { key: 'Tab' },
  { key: 'Left', content: <ArrowLeft aria-hidden /> },
  { key: 'Up', content: <ArrowUp aria-hidden /> },
  { key: 'Down', content: <ArrowDown aria-hidden /> },
  { key: 'Right', content: <ArrowRight aria-hidden /> },
];
const LOOK = 'shrink-0 min-w-10 flex-1 px-2 font-mono pointer-coarse:text-xs';

/** For fingers: the keys that a phone lacks, and a way to its own keyboard. */
export function DesktopKeyBar({
  screen,
  onPaste,
}: {
  screen: RefObject<DesktopHandle | null>;
  /** Null where the clipboards stay apart. */
  onPaste: (() => void) | null;
}) {
  const [held, setHeld] = useState<readonly Modifier[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  // The keyboard stays on the screen while a key of the bar is pressed.
  const keepFocus = (event: MouseEvent) => {
    event.preventDefault();
  };
  const press = (key: DesktopKey) => {
    screen.current?.press(key, held);
    setHeld([]);
  };
  return (
    <div
      role="group"
      aria-label="Keys"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-1 pointer-fine:hidden"
    >
      <Button
        variant="secondary"
        size="sm"
        aria-label="Keyboard"
        className={LOOK}
        onClick={() => input.current?.focus()}
      >
        <Keyboard aria-hidden />
      </Button>
      <textarea
        ref={input}
        aria-label="Type on the desktop"
        tabIndex={-1}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        // 16 pixels, or a phone zooms in.
        className="pointer-events-none fixed top-0 left-0 size-px resize-none text-base opacity-0"
        // Never empty, or a phone does not say that something is deleted.
        defaultValue=" "
        onInput={(event) => {
          const { value } = event.currentTarget;
          const change = event.nativeEvent as InputEvent;
          // A word that is being composed comes as a whole.
          if (change.isComposing) return;
          event.currentTarget.value = ' ';
          if (value === '') press('Backspace');
          else {
            const text = value.replace(/^ /, '');
            if (text !== '') screen.current?.type(text, held);
            setHeld([]);
          }
        }}
        onCompositionEnd={(event) => {
          const text = event.currentTarget.value.replace(/^ /, '');
          event.currentTarget.value = ' ';
          if (text !== '') screen.current?.type(text, held);
          setHeld([]);
        }}
      />
      {MODIFIERS.map((key) => {
        const isHeld = held.includes(key);
        return (
          <Button
            key={key}
            variant={isHeld ? 'default' : 'secondary'}
            size="sm"
            aria-pressed={isHeld}
            className={LOOK}
            onMouseDown={keepFocus}
            onClick={() => {
              setHeld(isHeld ? held.filter((other) => other !== key) : [...held, key]);
            }}
          >
            {key}
          </Button>
        );
      })}
      {KEYS.map(({ key, content }) => (
        <Button
          key={key}
          variant="secondary"
          size="sm"
          aria-label={key}
          className={LOOK}
          onMouseDown={keepFocus}
          onClick={() => {
            press(key);
          }}
        >
          {content ?? key}
        </Button>
      ))}
      {onPaste && (
        <Button
          variant="secondary"
          size="sm"
          aria-label="Paste"
          className={LOOK}
          onMouseDown={keepFocus}
          onClick={onPaste}
        >
          <ClipboardPaste aria-hidden />
        </Button>
      )}
    </div>
  );
}
