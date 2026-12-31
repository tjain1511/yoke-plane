import { ComposerPrimitive } from '@assistant-ui/react';
import { cn } from '@yoke/ui';
import { type ComponentPropsWithoutRef, type KeyboardEvent, memo, useLayoutEffect, useRef } from 'react';
import { isCommand } from '../../shell/shortcuts.ts';
import { apply, indent, outdent, wrap } from './edits.ts';
import { isInFence, type Token, tokensOf } from './tokens.ts';

/**
 * Everything that decides where a character is. The field and the layer below it have to share all of it,
 * or the caret leaves the text. One width for every character is what lets code look like code: in any
 * other font, a part in monospace would be wider than the same part in the field.
 */
const METRICS =
  'px-2 py-1.5 text-left font-mono text-sm/6 wrap-break-word whitespace-pre-wrap pointer-coarse:py-2.5 pointer-coarse:text-base/6 [font-variant-ligatures:none] [tab-size:4]';

export interface MarkdownInputProps extends Omit<
  ComponentPropsWithoutRef<'textarea'>,
  'value' | 'onChange' | 'onSelect' | 'style'
> {
  value: string;
  /** Where the caret is, or where the selection starts. */
  onCaret: (at: number) => void;
}

/**
 * The text field of a composer, which shows Markdown while it is typed. It is a plain textarea, so that
 * undo, input methods, spelling, phones and screen readers work as everywhere. Its characters are invisible;
 * the layer below shows the same ones with their style. Both are as high as the text and scroll as one.
 */
export function MarkdownInput({ value, onCaret, onKeyDown, className, ...props }: MarkdownInputProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  /** After Escape, Tab goes to the next control also from within code. */
  const leaving = useRef(false);

  // The browser scrolled to the caret before the layer had grown.
  useLayoutEffect(() => {
    if (!scroller.current || !layer.current || document.activeElement !== field.current) return;
    revealCaret(scroller.current, layer.current, field.current?.selectionEnd ?? 0);
  }, [value]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const mayLeave = leaving.current;
    leaving.current = event.key === 'Escape' || (mayLeave && event.key === 'Shift');
    edit(event, mayLeave);
  };

  return (
    <div ref={scroller} className={cn('overflow-y-auto overscroll-contain', className)}>
      <div className="relative">
        <div
          ref={layer}
          aria-hidden
          data-layer
          className={cn(
            METRICS,
            'pointer-events-none select-none',
            // On iPhones and iPads a textarea has 3 pixels at each side that no style takes away.
            'supports-[-webkit-touch-callout:none]:px-[calc(--spacing(2)+3px)]',
          )}
        >
          <Styled text={value} />
        </div>
        <ComposerPrimitive.Input
          asChild
          {...props}
          onKeyDown={handleKeyDown}
          onChange={({ target }) => {
            onCaret(target.selectionStart);
          }}
          onSelect={({ currentTarget }) => {
            onCaret(currentTarget.selectionStart);
          }}
        >
          <textarea
            ref={field}
            rows={1}
            className={cn(
              METRICS,
              // On top, but below its selection the text has to be seen.
              'absolute inset-0 size-full resize-none overflow-hidden bg-transparent caret-foreground outline-none selection:bg-brand/25',
              '[-webkit-text-fill-color:transparent] selection:[-webkit-text-fill-color:transparent]',
              'placeholder:font-sans placeholder:text-muted-foreground placeholder:[-webkit-text-fill-color:var(--muted-foreground)]',
            )}
          />
        </ComposerPrimitive.Input>
      </div>
    </div>
  );
}

/** The keys that do something else here than in any other field. */
function edit(event: KeyboardEvent<HTMLTextAreaElement>, mayLeave: boolean) {
  const { key, shiftKey, ctrlKey, metaKey, altKey, currentTarget: field, nativeEvent } = event;
  // An input method uses the same keys to choose what it writes. Safari says that only by the key code.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  if (nativeEvent.isComposing || nativeEvent.keyCode === 229) return;
  const { value, selectionStart: start, selectionEnd: end } = field;
  const selected = { value, start, end };
  const change = (next: Parameters<typeof apply>[1]) => {
    event.preventDefault();
    apply(field, next);
  };

  if (isCommand(nativeEvent) && !shiftKey && !altKey && value !== '') {
    // Without a text, Ctrl+B is still for the sidebar.
    const mark = { b: '**', i: '_' }[key.toLowerCase()];
    if (mark !== undefined) change(wrap(selected, mark, { toggles: true }));
    return;
  }
  if (ctrlKey || metaKey || altKey) return;
  if (key === '`' && start !== end) change(wrap(selected, '`'));
  if ((key !== 'Enter' && key !== 'Tab') || !isInFence(value, start)) return;
  if (key === 'Enter') {
    // With Shift it is a line break everywhere.
    if (!shiftKey) change({ from: start, to: end, insert: '\n', selection: [start + 1, start + 1] });
  } else if (!mayLeave) {
    const next = shiftKey ? outdent(selected) : indent(selected);
    // Nothing left to move: the focus goes back, as it does with this key everywhere.
    if (next) change(next);
  }
}

const TOKEN_CLASSES: Record<Token['kind'], string | undefined> = {
  text: undefined,
  mark: 'text-muted-foreground',
  // A ring is painted around and takes no room. Neither may have a padding or a margin.
  code: 'rounded-sm bg-muted ring-1 ring-border box-decoration-clone',
  // As wide on the inside as the text around it.
  fence: '-mx-1 block rounded-md bg-muted px-1 ring-1 ring-border',
  // Heavier strokes instead of a bold font, which some scripts have only in another width.
  strong: '[-webkit-text-stroke:0.04em]',
  emphasis: 'italic',
};

/** Without a character on it, the last line would have no height. */
const HOLDS_LINE = '\u200b';

const Styled = memo(function Styled({ text }: { text: string }) {
  const tokens = tokensOf(text);
  const needsLine = text === '' || text.endsWith('\n');
  const isOpen = isInFence(text, text.length);
  return (
    <>
      {tokens.map((token, index) => (
        <Piece
          key={index}
          token={token}
          after={needsLine && isOpen && index === tokens.length - 1 ? HOLDS_LINE : ''}
        />
      ))}
      {needsLine && !isOpen && HOLDS_LINE}
    </>
  );
});

function Piece({ token, after = '' }: { token: Token; after?: string }) {
  if (token.kind === 'text') return token.text + after;
  return (
    <span data-token={token.kind} className={TOKEN_CLASSES[token.kind]}>
      {'text' in token
        ? token.text
        : token.children.map((child, index) => <Piece key={index} token={child} />)}
      {after}
    </span>
  );
}

function revealCaret(scroller: HTMLElement, layer: HTMLElement, at: number) {
  if (scroller.scrollHeight <= scroller.clientHeight) return;
  const caret = placeOf(layer, at);
  const view = scroller.getBoundingClientRect();
  if (!caret) return;
  if (caret.bottom > view.bottom) scroller.scrollTop += caret.bottom - view.bottom;
  else if (caret.top < view.top) scroller.scrollTop -= view.top - caret.top;
}

/** Where a character of the layer is on the screen. */
function placeOf(layer: HTMLElement, at: number): DOMRect | undefined {
  const texts = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let left = at;
  let last: Node | null = null;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (left < length) return rectOf(node, left);
    left -= length;
    last = node;
  }
  // Behind the last one, which is on the same line.
  return last ? rectOf(last, (last.nodeValue?.length ?? 1) - 1) : undefined;
}

function rectOf(text: Node, at: number): DOMRect {
  const range = document.createRange();
  range.setStart(text, at);
  range.setEnd(text, at + 1);
  return range.getBoundingClientRect();
}
