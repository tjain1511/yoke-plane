import { Button, cn, Input, menuItemClassName } from '@yoke/ui';
import { Check, Search } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';

export interface SearchOption {
  value: string;
  /** In full, for the tooltip of a name that is cut. */
  name: string;
  title: ReactNode;
  detail?: string | undefined;
  icon: ReactNode;
  /** It is in the list, and cannot be chosen. The detail says why. */
  disabled?: boolean;
}

export interface SearchListProps {
  /** Names the field. */
  label: string;
  placeholder: string;
  text: string;
  onText: (text: string) => void;
  /** Names the list. */
  listLabel: string;
  options: readonly SearchOption[];
  selected?: string | undefined;
  onSelect: (value: string) => void;
  /** In place of the options: that they are loading, that there are none, or why. */
  instead?: ReactNode;
  /** Set while there are more than are shown. */
  more?: { load: () => void; isLoading: boolean } | undefined;
  /** Next to the field. */
  beside?: ReactNode;
}

/**
 * A field that searches a list which somebody else has, such as a git host. The field keeps the focus: arrow
 * keys move in the list and Enter chooses. The list keeps its height, so that nothing jumps while it loads.
 */
export function SearchList(props: SearchListProps) {
  const { label, placeholder, text, onText, listLabel, options, selected, onSelect, instead, more } = props;
  const id = useId();
  const [active, setActive] = useState<string | null>(selected ?? null);
  const usable = options.filter(({ disabled }) => disabled !== true);
  const current = usable.find(({ value }) => value === active) ?? usable[0];
  const idOf = (option: SearchOption) => `${id}-${String(options.indexOf(option))}`;
  const currentId = current && idOf(current);
  const input = useRef<HTMLInputElement>(null);
  // It can come after something that loaded, or in place of what had the focus.
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (currentId) document.getElementById(currentId)?.scrollIntoView({ block: 'nearest' });
  }, [currentId]);

  const onKeyDown = (event: KeyboardEvent) => {
    const at = current ? usable.indexOf(current) : 0;
    const last = usable.length - 1;
    if (event.key === 'ArrowDown') setActive(usable[at === last ? 0 : at + 1]?.value ?? null);
    else if (event.key === 'ArrowUp') setActive(usable[at === 0 ? last : at - 1]?.value ?? null);
    else if (event.key === 'Enter') {
      if (current && instead === undefined) onSelect(current.value);
    } else return;
    event.preventDefault();
  };
  return (
    <div className="grid grid-cols-1 gap-2">
      <div className="flex items-center gap-2 max-sm:flex-wrap">
        <div className="relative min-w-0 flex-1 max-sm:basis-full">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={input}
            type="text"
            role="combobox"
            aria-expanded
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-label={label}
            aria-activedescendant={instead === undefined ? currentId : undefined}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={placeholder}
            value={text}
            onChange={(event) => {
              onText(event.target.value);
            }}
            onKeyDown={onKeyDown}
            className="pl-8"
          />
        </div>
        {props.beside}
      </div>
      <div className="h-64 overflow-y-auto overscroll-contain rounded-lg border border-border p-1 max-sm:h-[38dvh]">
        {instead !== undefined && <div className="grid gap-2 p-2 text-sm">{instead}</div>}
        <ul id={`${id}-list`} role="listbox" aria-label={listLabel} hidden={instead !== undefined}>
          {options.map((option) => (
            // The field has the focus and handles the keys.
            <li
              key={option.value}
              id={idOf(option)}
              role="option"
              title={option.name}
              aria-selected={option.value === selected}
              aria-disabled={option.disabled === true}
              {...(option === current && { 'data-highlighted': '' })}
              {...(option.disabled && { 'data-disabled': '' })}
              className={cn(menuItemClassName, 'items-start [&>svg]:mt-0.5')}
              onPointerMove={() => {
                if (!option.disabled) setActive(option.value);
              }}
              onClick={() => {
                if (!option.disabled) onSelect(option.value);
              }}
            >
              {option.icon}
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate">{option.title}</span>
                {/* Between the two when they are read out. */ option.detail && ' '}
                {option.detail && (
                  <span className="truncate text-xs text-muted-foreground">{option.detail}</span>
                )}
              </span>
              {option.value === selected && <Check aria-hidden />}
            </li>
          ))}
        </ul>
        {more && instead === undefined && (
          <Button size="sm" variant="ghost" className="w-full" loading={more.isLoading} onClick={more.load}>
            Show more
          </Button>
        )}
      </div>
    </div>
  );
}
