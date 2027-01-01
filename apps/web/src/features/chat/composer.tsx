import { ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react';
import { PostMessage } from '@yoke/contracts';
import { cn, IconButton, Kbd } from '@yoke/ui';
import { ArrowUp, MessageSquareQuote, Square, X } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { AttachButton, ImageStrip } from '../attachments/composer-images.tsx';
import type { ComposerImages } from '../attachments/use-composer-images.ts';
import { commandKeys } from '../shell/shortcuts.ts';
import { completeDirective, type Directive, matchingCommands, matchingDirectives } from './directives.ts';
import { onDraftChanged, readDraft, writeDraft } from './drafts.ts';
import { MarkdownInput } from './editor/markdown-input.tsx';
import { isInFence } from './editor/tokens.ts';
import { COMPOSER_INPUT_ID } from './focus.ts';

export const MESSAGE_LIMIT = PostMessage.shape.body.maxLength ?? Infinity;
/** The count is only interesting near the limit. */
const SHOW_COUNT_FROM = MESSAGE_LIMIT * 0.9;
const count = (value: number) => value.toLocaleString('en');

const NO_COMMANDS: readonly Directive[] = [];

export interface ComposerProps {
  /** Under which the unsent text is kept. */
  draftKey: string;
  /** Those that go with the text. */
  images: ComposerImages;
  /** The subagent or the command that the message is about. */
  about?: { title: string; onRemove: () => void } | null;
  /** Why nothing can be written here, or null. */
  disabledReason: string | null;
  /** What was sent before is still on its way, and nothing else can be. */
  isSending?: boolean;
  /** When the agent gets the message, if not at once. */
  sendNote?: string | null;
  /** Null when no turn runs, or this person may not stop it. */
  onStop: (() => void) | null;
  stopping: boolean;
  /** Suggests the directives of the scripted harness. */
  suggestDirectives: boolean;
  /** Commands of the product and of plugins, to choose from after a slash. */
  commands?: readonly Directive[];
  /** Asked with the whole text. True when it was a command for the page, which is then not sent. */
  onCommand?: (text: string) => boolean;
  /** What else can be given to the agent, next to images. */
  tools?: ReactNode;
  /** What the next turns use. Shown below the text. */
  choices: ReactNode;
  /** More of them, below the frame. */
  options?: ReactNode;
  /** Asked before a message is sent. False keeps the text. */
  maySend?: () => boolean;
  autoFocus?: boolean;
}

export function Composer({
  draftKey,
  images,
  about = null,
  disabledReason,
  isSending = false,
  sendNote = null,
  onStop,
  stopping,
  suggestDirectives,
  commands = NO_COMMANDS,
  onCommand,
  tools,
  choices,
  options,
  maySend,
  autoFocus = false,
}: ComposerProps) {
  const text = useAuiState((state) => state.composer.text);
  const { composer, thread } = useAui();
  const tooLong = text.length > MESSAGE_LIMIT;
  const cannotSend = tooLong || images.problem !== null;
  const onlyImages = images.items.length > 0 && text.trim() === '';
  const [caret, setCaret] = useState(0);
  const inCode = isInFence(text, caret);
  const hintId = useId();
  const noteId = useId();
  useDraft(draftKey, text);
  const suggestions = useSuggestions(
    disabledReason === null ? { directives: suggestDirectives, commands } : null,
    text,
  );

  const runCommand = () => {
    if (!onCommand?.(text.trim())) return false;
    composer.setText('');
    return true;
  };
  /** For the Enter key and for the button, which the library handles apart. */
  const hold = (event: SyntheticEvent) => {
    if (runCommand()) event.preventDefault();
    else if (cannotSend || maySend?.() === false) event.preventDefault();
    else if (onlyImages && !isSending) {
      // The library sends nothing without a text.
      event.preventDefault();
      composer.setText('');
      thread.append('');
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-gutter pb-[max(--spacing(4),env(safe-area-inset-bottom))] max-md:px-3 max-md:pb-[max(--spacing(3),env(safe-area-inset-bottom))]">
      <ComposerPrimitive.Root className="relative" onSubmit={hold}>
        {suggestions.list}
        {/* One box to look at: the text, and below it the controls. */}
        <div
          className={cn(
            'relative grid grid-cols-1 rounded-2xl border border-input bg-raised p-2 shadow-sm transition-colors',
            // Only while somebody writes. The controls in it have rings of their own.
            'has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-ring',
            disabledReason !== null && 'border-border bg-muted shadow-none',
            tooLong && 'border-destructive',
          )}
          onPaste={images.onPaste}
        >
          {about && (
            <p className="arrive mb-1.5 flex max-w-full min-w-0 items-center gap-1.5 justify-self-start rounded-md bg-muted py-1 pr-1 pl-2 text-xs">
              <MessageSquareQuote aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">About: {about.title}</span>
              <IconButton label="Not about it" className="size-6" onClick={about.onRemove}>
                <X aria-hidden />
              </IconButton>
            </p>
          )}
          <ImageStrip images={images} />
          <MarkdownInput
            id={COMPOSER_INPUT_ID}
            value={text}
            onCaret={setCaret}
            aria-label="Message"
            aria-describedby={disabledReason === null ? hintId : noteId}
            aria-invalid={tooLong}
            {...suggestions.inputProps}
            onKeyDown={(event) => {
              // While the agent works as well, when nothing can be sent.
              if (event.key === 'Enter' && !hasModifier(event) && runCommand()) event.preventDefault();
              else suggestions.inputProps.onKeyDown?.(event);
            }}
            autoFocus={autoFocus}
            disabled={disabledReason !== null}
            placeholder={disabledReason === null ? 'Ask the agent to do something' : ''}
            enterKeyHint={inCode ? 'enter' : 'send'}
            // Beside the keyboard of a phone there still has to be a conversation to see.
            className="max-h-[min(--spacing(60),40dvh)]"
          />
          <div className="@container mt-1.5 flex items-center gap-2 pointer-coarse:gap-1">
            <div className="flex min-w-0 flex-1 items-center gap-1 pointer-coarse:gap-0">
              {disabledReason === null && <AttachButton images={images} />}
              {tools}
              {choices}
            </div>
            {disabledReason === null && (
              // Still the description of the field where there is no room to show it.
              <span id={hintId} className="shrink-0 text-xs text-muted-foreground @max-xl:hidden">
                {isSending
                  ? 'It can be sent in a moment'
                  : inCode
                    ? `Enter for a new line, ${commandKeys('Enter')} to send`
                    : (sendNote ?? 'Enter to send, Shift+Enter for a new line')}
                {inCode && <span className="sr-only">. Escape, then Tab, leaves the code</span>}
              </span>
            )}
            {onStop && (
              <IconButton
                label="Stop"
                variant="outline"
                className="rounded-xl"
                loading={stopping}
                onClick={onStop}
              >
                <Square aria-hidden className="fill-current" />
              </IconButton>
            )}
            {onlyImages ? (
              <IconButton
                type="submit"
                label="Send"
                variant="default"
                className="rounded-xl"
                disabled={cannotSend || isSending}
              >
                <ArrowUp aria-hidden />
              </IconButton>
            ) : (
              <ComposerPrimitive.Send asChild disabled={cannotSend} onClick={hold}>
                <IconButton label="Send" variant="default" className="rounded-xl">
                  <ArrowUp aria-hidden />
                </IconButton>
              </ComposerPrimitive.Send>
            )}
          </div>
        </div>
      </ComposerPrimitive.Root>
      {options}
      {(disabledReason !== null || text.length > SHOW_COUNT_FROM) && (
        <p className="mt-2 flex items-center justify-between gap-4 px-1 text-xs text-muted-foreground">
          <span id={noteId}>{disabledReason}</span>
          {text.length > SHOW_COUNT_FROM && (
            <span role="status" className={cn(tooLong && 'text-destructive')}>
              {count(text.length)} of {count(MESSAGE_LIMIT)} characters
            </span>
          )}
        </p>
      )}
    </div>
  );
}

const hasModifier = ({ shiftKey, ctrlKey, metaKey, altKey, nativeEvent }: KeyboardEvent) =>
  shiftKey || ctrlKey || metaKey || altKey || nativeEvent.isComposing;

function useDraft(draftKey: string, text: string) {
  const { composer } = useAui();
  useEffect(() => {
    const draft = readDraft(draftKey);
    if (draft !== '') composer.setText(draft);
  }, [composer, draftKey]);
  // After the first effect on purpose: it has read the draft before this overwrites it.
  useEffect(() => {
    writeDraft(draftKey, text);
  }, [draftKey, text]);
  useEffect(
    () =>
      onDraftChanged(draftKey, (changed) => {
        composer.setText(changed);
      }),
    [composer, draftKey],
  );
}

/**
 * A list above the input. Arrow keys choose, Tab inserts, Escape closes. Enter sends, except where only a part
 * of a command is written: then it inserts the chosen one.
 */
function useSuggestions(
  enabled: { directives: boolean; commands: readonly Directive[] } | null,
  text: string,
) {
  const { composer } = useAui();
  const listId = useId();
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const chosen = useRef<HTMLLIElement>(null);
  const open = enabled !== null && closedFor !== text;
  const commands = open ? matchingCommands(text, enabled.commands) : [];
  const directives = [...commands, ...(open && enabled.directives ? matchingDirectives(text) : [])];
  const current = directives[Math.min(selected, directives.length - 1)]?.command;
  useEffect(() => {
    if (current !== undefined) chosen.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  if (directives.length === 0) return { list: null, inputProps: { onKeyDown: undefined } };

  const index = Math.min(selected, directives.length - 1);
  const optionId = (at: number) => `${listId}-${String(at)}`;
  const insert = (directive: Directive) => {
    composer.setText(completeDirective(text, directive));
    setSelected(0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const current = directives[index];
    const unfinished = index < commands.length && current?.command !== text;
    if (event.key === 'ArrowDown') setSelected((index + 1) % directives.length);
    else if (event.key === 'ArrowUp') setSelected((index - 1 + directives.length) % directives.length);
    else if (event.key === 'Tab' && !event.shiftKey && current) insert(current);
    else if (event.key === 'Enter' && !hasModifier(event) && unfinished && current) insert(current);
    else if (event.key === 'Escape') setClosedFor(text);
    else return;
    event.preventDefault();
  };
  const what = commands.length > 0 ? 'Commands' : 'Directives';
  return {
    inputProps: {
      onKeyDown,
      'aria-autocomplete': 'list' as const,
      'aria-controls': listId,
      'aria-activedescendant': optionId(index),
    },
    list: (
      <div className="absolute inset-x-0 bottom-full z-(--z-popover) mb-2 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md animate-rise-in">
        <p className="flex items-center justify-between px-2 py-1.5 text-xs text-muted-foreground">
          <span>{commands.length > 0 ? 'Commands' : 'Directives of the scripted harness'}</span>
          <span className="max-sm:hidden">
            <Kbd>Tab</Kbd> to insert
          </span>
        </p>
        <ul
          id={listId}
          role="listbox"
          aria-label={what}
          className="max-h-[min(--spacing(72),40dvh)] overflow-y-auto overscroll-contain"
        >
          {directives.map((directive, at) => (
            <li
              key={directive.command}
              ref={at === index ? chosen : undefined}
              id={optionId(at)}
              role="option"
              aria-selected={at === index}
              className="flex cursor-pointer pointer-coarse:min-h-11 pointer-coarse:items-center flex-wrap items-baseline justify-between gap-x-4 rounded-md px-2 py-1.5 text-sm hover:bg-accent aria-selected:bg-accent"
              // Before the input loses the focus.
              onMouseDown={(event) => {
                event.preventDefault();
                insert(directive);
              }}
            >
              <code className="font-mono text-xs wrap-anywhere">{directive.usage}</code>
              <span className="line-clamp-2 min-w-0 text-xs text-muted-foreground wrap-anywhere">
                {directive.description}
              </span>
            </li>
          ))}
        </ul>
      </div>
    ),
  };
}
