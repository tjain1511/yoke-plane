import { Check } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from 'react';
import { cn } from '../lib/cn.ts';
import { menuItemClassName, menuLabelClassName } from './menu-styles.ts';

export interface PickerOption {
  value: string;
  label: string;
  /** Of any length: it wraps. Read out after the label. */
  description?: ReactNode;
  /** Why it cannot be chosen. Shown in place of the description. */
  problem?: string | null;
}

export interface PickerListProps {
  /** Shown above the options, and names the list. */
  label: string;
  options: readonly PickerOption[];
  value: string | null;
  onSelect: (value: string) => void;
  /** From how many options on there is a search field. */
  searchFrom?: number;
}

/**
 * One choice from a list, for a popover. Arrow keys move, Enter chooses, and a long list can be searched.
 * What cannot be chosen stays in the list and says why.
 */
export function PickerList({ label, options, value, onSelect, searchFrom = 8 }: PickerListProps) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(value);
  // Only the list in use shows where it is, because a popover can hold several.
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const searchable = options.length >= searchFrom;
  const words = query.trim().toLowerCase();
  const shown = options.filter((option) => option.label.toLowerCase().includes(words));
  const usable = shown.filter(({ problem }) => !problem);
  const current = usable.find((option) => option.value === active) ?? usable[0];
  const idOf = (option: PickerOption) => `${id}-${String(options.indexOf(option))}`;
  const currentId = current && idOf(current);

  useEffect(() => {
    if (currentId) document.getElementById(currentId)?.scrollIntoView({ block: 'nearest' });
  }, [currentId]);

  const onKeyDown = (event: KeyboardEvent) => {
    const at = current ? usable.indexOf(current) : 0;
    const last = usable.length - 1;
    const targets: Record<string, number> = {
      ArrowDown: at === last ? 0 : at + 1,
      ArrowUp: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    };
    const target = targets[event.key];
    if (target !== undefined) setActive(usable[target]?.value ?? null);
    else if (current && (event.key === 'Enter' || (event.key === ' ' && !searchable))) {
      onSelect(current.value);
    } else return;
    event.preventDefault();
  };
  const keys = { 'aria-activedescendant': currentId, onKeyDown };
  return (
    <div
      className="grid min-h-0 gap-1"
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
      }}
      onPointerEnter={() => {
        setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
    >
      <p id={`${id}-label`} className={menuLabelClassName}>
        {label}
      </p>
      {searchable && (
        <input
          type="text"
          role="combobox"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-label={`Search: ${label}`}
          placeholder="Search"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          className="mx-1 mb-1 h-8 rounded-md border border-input bg-background px-2 text-sm placeholder:text-muted-foreground pointer-coarse:h-11 pointer-coarse:text-base"
          {...keys}
        />
      )}
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-labelledby={`${id}-label`}
        // The highlighted option shows where the keyboard is.
        className="outline-none"
        {...(searchable ? {} : { tabIndex: 0, ...keys })}
      >
        {shown.map((option) => (
          // The list or the search field has the focus and handles the keys.
          <li
            key={option.value}
            id={idOf(option)}
            role="option"
            aria-labelledby={`${idOf(option)}-label`}
            {...((option.problem ?? option.description) && {
              'aria-describedby': `${idOf(option)}-description`,
            })}
            aria-selected={option.value === value}
            aria-disabled={Boolean(option.problem)}
            {...(option === current && (focused || hovered) && { 'data-highlighted': '' })}
            {...(option.problem && { 'data-disabled': '' })}
            className={cn(menuItemClassName, 'pr-8')}
            onPointerMove={() => {
              if (!option.problem) setActive(option.value);
            }}
            onClick={() => {
              if (!option.problem) onSelect(option.value);
            }}
          >
            <span className="grid min-w-0 gap-0.5">
              <span id={`${idOf(option)}-label`} className="wrap-anywhere">
                {option.label}
              </span>
              {(option.problem ?? option.description) && (
                <span
                  id={`${idOf(option)}-description`}
                  className="text-xs text-muted-foreground first-letter:uppercase"
                >
                  {option.problem ?? option.description}
                </span>
              )}
            </span>
            {option.value === value && <Check aria-hidden className="absolute right-2" />}
          </li>
        ))}
      </ul>
      {shown.length === 0 && (
        <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
          Nothing matches.
        </p>
      )}
    </div>
  );
}
