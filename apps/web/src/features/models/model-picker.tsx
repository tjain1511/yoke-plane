import type { HarnessModelsView, ModelChoice, ReasoningEffort } from '@yoke/contracts';
import {
  Badge,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSegment,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useMediaQuery,
} from '@yoke/ui';
import { ChevronLeft, ChevronRight, Lock, Pencil, Plug } from 'lucide-react';
import { type KeyboardEvent, type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  answeringEffort,
  defaultEffort,
  defaultLabel,
  EFFORT_NAMES,
  effortsFor,
  isListed,
  splitModels,
  withModel,
} from './models.ts';
import { NameModelDialog } from './name-model.tsx';

/** From here on a second menu fits beside the first. */
const WIDE = '(min-width: 40rem)';
/** Those that a plan feels, whatever the model. */
const HEAVY: readonly ReasoningEffort[] = ['max', 'ultra', 'persistent'];

type Page = 'effort' | 'models' | 'account';

const rowOf = (page: Page) => `[data-opens="${page}"]`;

export interface HarnessTab {
  value: string;
  label: string;
  /** Why it cannot be chosen, or null. */
  problem: string | null;
  /** Choosing it leads to connecting an account. */
  needsAccount: boolean;
}

export interface ModelPickerProps {
  /** The button that opens it. */
  trigger: ReactElement;
  /** Null for a harness without a choice. */
  view: HarnessModelsView | null;
  choice: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  disabled?: boolean;
  /** Said above the models, for example from when on they apply. */
  note?: string | undefined;
  /** To choose the harness as well. */
  harness?: { value: string; options: readonly HarnessTab[]; onSelect: (value: string) => void };
  /** Whose login is used. Absent when there is nothing to choose. */
  account?:
    | {
        value: string;
        options: readonly { value: string; label: string; description: string }[];
        onSelect: (value: string) => void;
      }
    | undefined;
  /** Takes the focus after a choice. Without it, the focus goes back to the button. */
  focusAfterwards?: () => void;
}

/**
 * Which model answers, and how much it thinks. Only the models scroll: what is below them is always in
 * sight and opens beside the menu, or in its place where there is no room.
 */
export function ModelPicker({
  trigger,
  view,
  choice,
  onChange,
  disabled = false,
  note,
  harness,
  account,
  focusAfterwards,
}: ModelPickerProps) {
  const wide = useMediaQuery(WIDE);
  const [page, setPage] = useState<Page | null>(null);
  const [naming, setNaming] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  /** Where the focus belongs when the menu is gone. Null: on the button. */
  const next = useRef<'afterwards' | 'elsewhere' | null>(null);
  /** What to focus once it is there, the best first: in place, what had the focus is gone. */
  const targets = useRef<string[]>([]);

  const focusFirst = (selectors: string[]) => {
    for (const selector of selectors) {
      const found = content.current?.querySelector<HTMLElement>(selector);
      if (!found) continue;
      found.focus();
      return;
    }
  };
  useEffect(() => {
    focusFirst(targets.current);
    targets.current = [];
  }, [page]);
  const enter = (to: Page) => {
    targets.current = ['[role=menuitemradio][data-state=checked]', '[data-back]'];
    setPage(to);
  };
  const back = () => {
    if (page) targets.current = [rowOf(page)];
    setPage(null);
  };

  const done = () => {
    if (!focusAfterwards) return;
    next.current = 'afterwards';
    // What is typed while the menu fades out belongs there already.
    focusAfterwards();
  };
  const take = (change: ModelChoice) => {
    done();
    onChange(change);
  };

  const { model } = choice;
  const efforts = view ? effortsFor(view, model) : [];
  const effort = view && answeringEffort(view, choice);
  const { first, more } = view ? splitModels(view, model) : { first: [], more: [] };
  const inPlace = wide ? null : page;

  const chooseModel = (id: string) => {
    if (view) take(withModel(view, choice, id === '' ? null : id));
  };
  const nameModel = view?.customAllowed && (
    <DropdownMenuItem
      onSelect={() => {
        next.current = 'elsewhere';
        setNaming(true);
      }}
    >
      <Pencil aria-hidden />
      Another model…
    </DropdownMenuItem>
  );

  const pages: { name: Page; title: string; value?: string | undefined; body: ReactNode }[] = [];
  if (view && efforts.length > 0 && view.effortLocked === null) {
    pages.push({
      name: 'effort',
      title: 'Effort',
      value: effort ? EFFORT_NAMES[effort] : 'Default',
      body: (
        <Efforts
          efforts={efforts}
          usual={defaultEffort(view, model)}
          chosen={effort}
          onSelect={(reasoningEffort) => {
            take({ model, reasoningEffort });
          }}
        />
      ),
    });
  }
  if (more.length > 0) {
    pages.push({
      name: 'models',
      title: 'More models',
      body: (
        <>
          <DropdownMenuRadioGroup aria-label="More models" value={model ?? ''} onValueChange={chooseModel}>
            {more.map(modelRow)}
          </DropdownMenuRadioGroup>
          {nameModel && (
            <>
              <DropdownMenuSeparator />
              {nameModel}
            </>
          )}
        </>
      ),
    });
  }
  if (account) {
    pages.push({
      name: 'account',
      title: 'Account',
      value: account.options.find(({ value }) => value === account.value)?.label,
      body: (
        <DropdownMenuRadioGroup
          aria-label="Account"
          value={account.value}
          onValueChange={(value) => {
            done();
            account.onSelect(value);
          }}
        >
          {account.options.map(({ value, label, description }) => (
            <Row key={value} value={value} title={label} text={description} />
          ))}
        </DropdownMenuRadioGroup>
      ),
    });
  }
  const opened = pages.find(({ name }) => name === inPlace);

  return (
    <>
      <DropdownMenu
        // The composer can take the focus while the menu fades out.
        modal={false}
        onOpenChange={(open) => {
          if (!open) return;
          next.current = null;
          setPage(null);
        }}
      >
        <DropdownMenuTrigger asChild disabled={disabled}>
          {trigger}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={content}
          align="start"
          className={cn(
            'flex w-84 max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0',
            'max-h-[min(--spacing(120),var(--radix-dropdown-menu-content-available-height))]',
            // An item under the pointer would take the focus back.
            'data-[state=closed]:pointer-events-none',
          )}
          onEscapeKeyDown={(event) => {
            if (!opened) return;
            event.preventDefault();
            back();
          }}
          onKeyDown={(event) => {
            if (!opened || event.key !== 'ArrowLeft') return;
            event.preventDefault();
            back();
          }}
          onPointerDownOutside={() => {
            // The person went somewhere else, for example to the next control.
            next.current = 'elsewhere';
          }}
          onCloseAutoFocus={(event) => {
            if (next.current === null) return;
            event.preventDefault();
            if (next.current === 'afterwards') focusAfterwards?.();
          }}
        >
          {opened ? (
            <div key={opened.name} className="overflow-y-auto p-1">
              <DropdownMenuItem
                data-back=""
                className="font-medium"
                onSelect={(event) => {
                  event.preventDefault();
                  back();
                }}
              >
                <ChevronLeft aria-hidden />
                <span className="sr-only">Back from</span> {opened.title}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {opened.body}
            </div>
          ) : (
            <>
              {harness && harness.options.length > 1 && (
                <HarnessTabs
                  {...harness}
                  onSelect={(value) => {
                    // More can be chosen before it closes.
                    next.current ??= 'afterwards';
                    harness.onSelect(value);
                  }}
                  onConnect={() => {
                    next.current = 'elsewhere';
                  }}
                />
              )}
              {view && (
                <div data-scrolls="" className="min-h-0 flex-1 overflow-y-auto p-1">
                  <DropdownMenuLabel>Model</DropdownMenuLabel>
                  {note && <p className="px-2 pb-1.5 text-xs text-muted-foreground">{note}</p>}
                  <DropdownMenuRadioGroup aria-label="Model" value={model ?? ''} onValueChange={chooseModel}>
                    <Row value="" title={defaultLabel(view)} text="Follows the settings" />
                    {first.map(modelRow)}
                    {model !== null && !isListed(view, model) && (
                      <Row value={model} title={model} text="Not in the list" />
                    )}
                  </DropdownMenuRadioGroup>
                </div>
              )}
              {(pages.length > 0 || efforts.length > 0 || nameModel) && (
                <div className={cn('shrink-0 p-1', view && 'border-t border-border')}>
                  {view?.effortLocked && efforts.length > 0 && (
                    <DropdownMenuItem disabled className="data-disabled:opacity-100">
                      <span className="grid gap-0.5">
                        Effort
                        <span className="text-xs text-muted-foreground">{view.effortLocked}</span>
                      </span>
                      <span className="ml-auto text-muted-foreground">
                        {effort ? EFFORT_NAMES[effort] : 'Default'}
                      </span>
                      <Lock aria-hidden className="text-muted-foreground" />
                    </DropdownMenuItem>
                  )}
                  {pages.map(({ name, title, value, body }) => {
                    const row = (
                      <>
                        <span className="shrink-0">{title}</span>
                        {value !== undefined && (
                          <span className="ml-auto truncate text-muted-foreground">{value}</span>
                        )}
                      </>
                    );
                    // The space on its left is taken by the value, if there is one.
                    const chevron = value !== undefined && '[&>svg:last-child]:ml-0';
                    return wide ? (
                      <DropdownMenuSub
                        key={name}
                        open={page === name}
                        onOpenChange={(open) => {
                          setPage((current) => (open ? name : current === name ? null : current));
                        }}
                      >
                        <DropdownMenuSubTrigger data-opens={name} className={cn(chevron)}>
                          {row}
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent
                          className="w-72 data-[state=closed]:pointer-events-none"
                          onEscapeKeyDown={(event) => {
                            // Back to the row, and not out of the menu.
                            event.preventDefault();
                            setPage(null);
                            focusFirst([rowOf(name)]);
                          }}
                        >
                          {body}
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    ) : (
                      <DropdownMenuItem
                        key={name}
                        data-opens={name}
                        aria-haspopup="menu"
                        className={cn(chevron)}
                        onSelect={(event) => {
                          event.preventDefault();
                          enter(name);
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== 'ArrowRight') return;
                          event.preventDefault();
                          enter(name);
                        }}
                      >
                        {row}
                        <ChevronRight aria-hidden className="ml-auto text-muted-foreground" />
                      </DropdownMenuItem>
                    );
                  })}
                  {more.length === 0 && nameModel}
                </div>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {view && (
        <NameModelDialog
          open={naming}
          initial={isListed(view, model) ? '' : (model ?? '')}
          onDone={(id) => {
            setNaming(false);
            if (id !== null) onChange(withModel(view, choice, id));
          }}
          {...(focusAfterwards && {
            onCloseAutoFocus: (event: Event) => {
              event.preventDefault();
              focusAfterwards();
            },
          })}
        />
      )}
    </>
  );
}

const modelRow = ({ id, label, description, allowed, reason }: HarnessModelsView['models'][number]) => (
  <Row
    key={id}
    value={id}
    title={label}
    text={description}
    problem={allowed ? null : (reason ?? 'Not allowed')}
  />
);

function Row({ value, title, text, problem = null, badge }: RowProps) {
  return (
    <DropdownMenuRadioItem value={value} disabled={problem !== null} textValue={title}>
      <span className="grid min-w-0 gap-0.5">
        <span className="flex items-center gap-2">
          <span className="truncate">{title}</span>
          {badge && <Badge variant="outline">{badge}</Badge>}
        </span>
        {problem === null ? (
          text && (
            <span title={text} className="truncate text-xs text-muted-foreground">
              {text}
            </span>
          )
        ) : (
          <span className="text-xs text-muted-foreground">{problem}</span>
        )}
      </span>
    </DropdownMenuRadioItem>
  );
}
interface RowProps {
  value: string;
  title: string;
  /** One line. */
  text?: string | null;
  /** Why it cannot be chosen. Shown in place of the text. */
  problem?: string | null;
  badge?: string | undefined;
}

function Efforts({
  efforts,
  usual,
  chosen,
  onSelect,
}: {
  efforts: readonly ReasoningEffort[];
  /** The default, if it is known. */
  usual: ReasoningEffort | null;
  chosen: ReasoningEffort | null;
  /** Null for the default. */
  onSelect: (effort: ReasoningEffort | null) => void;
}) {
  return (
    <>
      <p className="px-2 pt-1.5 pb-2 text-xs text-muted-foreground">
        How much the model thinks before it answers. More can make the answer better, but also slower, and it
        uses up limits sooner.
      </p>
      <DropdownMenuRadioGroup
        aria-label="Effort"
        value={chosen ?? ''}
        onValueChange={(value) => {
          const effort = efforts.find((known) => known === value) ?? null;
          onSelect(effort === usual ? null : effort);
        }}
      >
        {usual === null && <Row value="" title="Default" text="The harness decides" />}
        {efforts.map((effort) => (
          <Row
            key={effort}
            value={effort}
            title={EFFORT_NAMES[effort]}
            badge={effort === usual ? 'Default' : undefined}
            text={HEAVY.includes(effort) ? 'Uses up a plan’s limits much faster' : null}
          />
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

function HarnessTabs({
  value,
  options,
  onSelect,
  onConnect,
}: NonNullable<ModelPickerProps['harness']> & { onConnect: () => void }) {
  return (
    <DropdownMenuRadioGroup
      aria-label="Harness"
      value={value}
      onValueChange={onSelect}
      className="shrink-0 border-b border-border p-2"
    >
      <div className="flex flex-wrap gap-0.5 rounded-lg bg-muted p-0.5">
        {options
          .filter(({ problem }) => problem === null)
          .map(({ value: kind, label, needsAccount }) => (
            <DropdownMenuSegment
              key={kind}
              value={kind}
              textValue={label}
              onKeyDown={moveInRow}
              onSelect={(event) => {
                // Its models are below, and one of them is often the next choice.
                if (needsAccount) onConnect();
                else event.preventDefault();
              }}
            >
              {needsAccount && <Plug aria-hidden />}
              {label}
              {needsAccount && <span className="sr-only">Needs an account. Choose it to connect one</span>}
            </DropdownMenuSegment>
          ))}
      </div>
      {options.map(
        ({ value: kind, label, problem }) =>
          problem !== null && (
            <DropdownMenuSegment key={kind} value={kind} disabled className="justify-start pb-0">
              {label}: {problem}
            </DropdownMenuSegment>
          ),
      )}
    </DropdownMenuRadioGroup>
  );
}

/** Left and right go through the row, down leaves it. The menu itself only knows up and down. */
function moveInRow(event: KeyboardEvent<HTMLElement>) {
  const row = event.currentTarget.parentElement;
  const menu = event.currentTarget.closest('[role=menu]');
  if (!row || !menu) return;
  const usable = '[role^=menuitem]:not([data-disabled])';
  const tabs = [...row.querySelectorAll<HTMLElement>(usable)];
  const at = tabs.indexOf(event.currentTarget);
  const to = {
    ArrowRight: tabs[(at + 1) % tabs.length],
    ArrowLeft: tabs.at(at - 1),
    ArrowDown: [...menu.querySelectorAll<HTMLElement>(usable)].find((item) => !tabs.includes(item)),
  }[event.key];
  if (!to) return;
  event.preventDefault();
  to.focus();
}
