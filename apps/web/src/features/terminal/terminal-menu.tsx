import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  IconButton,
} from '@yoke/ui';
import { Ellipsis } from 'lucide-react';
import { type RefObject, useRef } from 'react';
import type { PredictionMode } from './prediction.ts';
import { FONT_SIZES, type TerminalPreferences } from './terminal-preferences.ts';
import type { ScreenHandle } from './terminal-screen.tsx';

const USUAL_FONT_SIZE = 14;
const PREDICTIONS: Record<PredictionMode, string> = {
  auto: 'When the machine is far away',
  on: 'Always',
  off: 'Never',
};

interface TerminalMenuProps {
  preferences: TerminalPreferences;
  onChange: (changes: Partial<TerminalPreferences>) => void;
  screen: RefObject<ScreenHandle | null>;
  onSearch: () => void;
}

export function TerminalMenu({ preferences, onChange, screen, onSearch }: TerminalMenuProps) {
  /** The field of the search can have the focus only when the menu is gone. */
  const searches = useRef(false);
  const size = preferences.fontSize ?? USUAL_FONT_SIZE;
  const resize = (fontSize: number) => (event: Event) => {
    // Stays open, because one step is rarely enough.
    event.preventDefault();
    onChange({ fontSize });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="Terminal options" className="size-7">
          <Ellipsis aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-60"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (searches.current) onSearch();
          else screen.current?.focus();
          searches.current = false;
        }}
      >
        <DropdownMenuItem onSelect={() => screen.current?.copy()}>
          Copy <DropdownMenuShortcut>Ctrl+Shift+C</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => screen.current?.paste()}>
          Paste <DropdownMenuShortcut>Ctrl+Shift+V</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            searches.current = true;
          }}
        >
          Search <DropdownMenuShortcut>Ctrl+Shift+F</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => screen.current?.clear()}>Clear</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={size >= FONT_SIZES.largest} onSelect={resize(size + 1)}>
          Larger text <DropdownMenuShortcut>{size} px</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={size <= FONT_SIZES.smallest} onSelect={resize(size - 1)}>
          Smaller text
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show keys before the echo</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={preferences.prediction}
            onValueChange={(value) => {
              onChange({ prediction: value as PredictionMode });
            }}
          >
            {Object.entries(PREDICTIONS).map(([value, name]) => (
              <DropdownMenuRadioItem key={value} value={value}>
                {name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={preferences.copyOnSelect}
          onCheckedChange={(copyOnSelect) => {
            onChange({ copyOnSelect });
          }}
        >
          Copy what is selected
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={preferences.screenReader}
          onCheckedChange={(screenReader) => {
            onChange({ screenReader });
          }}
        >
          Screen reader support
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
