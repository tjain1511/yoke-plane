import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
} from '@yoke/ui';
import { AppWindow, ClipboardPaste, Ellipsis, Eye, Keyboard } from 'lucide-react';
import type { DesktopKey, Modifier } from './desktop-keys.ts';
import { type DesktopPreferences, DesktopPicture, DesktopSize } from './desktop-preferences.ts';

const SIZES: Record<DesktopSize, string> = {
  match: 'Desktop as large as the panel',
  fit: 'Fit the picture to the panel',
  actual: 'Actual size (100%)',
};
const PICTURES: Record<DesktopPicture, string> = {
  auto: 'Automatic quality',
  sharp: 'Sharp, uses more data',
  light: 'Light, for a slow connection',
};
/** What the browser or the computer keeps for itself. */
const EATEN: { label: string; key: DesktopKey; held: readonly Modifier[] }[] = [
  { label: 'Esc', key: 'Esc', held: [] },
  { label: 'Alt+Tab', key: 'Tab', held: ['Alt'] },
  { label: 'Ctrl+T', key: 'T', held: ['Ctrl'] },
  { label: 'Ctrl+W', key: 'W', held: ['Ctrl'] },
  { label: 'Ctrl+Alt+Del', key: 'Delete', held: ['Ctrl', 'Alt'] },
];

interface DesktopMenuProps {
  /** Where messages and menus go in full screen, which shows nothing outside of it. */
  container: HTMLElement | undefined;
  preferences: DesktopPreferences;
  onPrefer: (change: Partial<DesktopPreferences>) => void;
  viewOnly: boolean;
  /** Null: the person only watches, and can do no more. */
  onWatch: (() => void) | null;
  /** Null without a picture, or while it is only watched. */
  onPress: ((key: DesktopKey, held: readonly Modifier[]) => void) | null;
  onPaste: (() => void) | null;
  /** Null where it is already in a window of its own. */
  onWindow: (() => void) | null;
}

/** All that is not needed all the time, so that the bar stays short on a phone, too. */
export function DesktopMenu(props: DesktopMenuProps) {
  const { container, preferences, onPrefer, viewOnly, onWatch, onPress, onPaste, onWindow } = props;
  const size = viewOnly && preferences.size === 'match' ? 'fit' : preferences.size;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton label="More for the desktop" className="size-7">
          <Ellipsis aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" container={container}>
        {onPress && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Keyboard aria-hidden />
              Send keys
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent container={container}>
              {EATEN.map(({ label, key, held }) => (
                <DropdownMenuItem
                  key={label}
                  onSelect={() => {
                    onPress(key, held);
                  }}
                >
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {onPaste && (
          <DropdownMenuItem onSelect={onPaste}>
            <ClipboardPaste aria-hidden />
            Paste text…
          </DropdownMenuItem>
        )}
        {!viewOnly && (
          <DropdownMenuCheckboxItem
            checked={preferences.keys}
            onCheckedChange={(keys) => {
              onPrefer({ keys });
            }}
          >
            My keys go to the desktop
          </DropdownMenuCheckboxItem>
        )}
        {!viewOnly && <DropdownMenuSeparator />}
        <DropdownMenuLabel>Size</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={size}
          onValueChange={(value) => {
            onPrefer({ size: DesktopSize.parse(value) });
          }}
        >
          {DesktopSize.options
            // Who only watches does not change it for others.
            .filter((option) => option !== 'match' || !viewOnly)
            .map((option) => (
              <DropdownMenuRadioItem key={option} value={option}>
                {SIZES[option]}
              </DropdownMenuRadioItem>
            ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuLabel>Picture</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={preferences.picture}
          onValueChange={(value) => {
            onPrefer({ picture: DesktopPicture.parse(value) });
          }}
        >
          {DesktopPicture.options.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {PICTURES[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {(onWatch !== null || onWindow !== null) && <DropdownMenuSeparator />}
        {onWatch && (
          <DropdownMenuItem onSelect={onWatch}>
            <Eye aria-hidden />
            Only watch
          </DropdownMenuItem>
        )}
        {onWindow && (
          <DropdownMenuItem onSelect={onWindow}>
            <AppWindow aria-hidden />
            Open in new window
          </DropdownMenuItem>
        )}
        {!viewOnly && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground pointer-fine:hidden">
            Tap to click, hold for the other button, drag two fingers to scroll.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
