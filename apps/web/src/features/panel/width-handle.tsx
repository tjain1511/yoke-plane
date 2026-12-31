import type { PointerEvent } from 'react';
import { type ViewPreferences, WIDTHS } from '../workspace/view-preferences.ts';

type Size = keyof typeof WIDTHS;

interface WidthHandleProps {
  /** Which width: lists need less than what is there to be read. */
  of: Size;
  value: number;
  onChange: (change: Partial<ViewPreferences>) => void;
}

/** At the edge of the panel. Changes its width by dragging, or with the arrow keys. */
export function WidthHandle({ of, value, onChange }: WidthHandleProps) {
  const { smallest, largest, step, unit } = WIDTHS[of];
  const change = (next: number) => {
    onChange({ [of]: Math.min(largest, Math.max(smallest, next)) });
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const { currentTarget: handle, pointerId, clientX } = event;
    const panel = handle.parentElement?.getBoundingClientRect();
    if (!panel || !handle.hasPointerCapture(pointerId)) return;
    const whole =
      unit === '%'
        ? (handle.closest('aside')?.parentElement?.clientWidth ?? 0) / 100
        : Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (whole > 0) change(Math.round((panel.right - clientX) / whole));
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Width of the panel"
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={smallest}
      aria-valuemax={largest}
      className="absolute inset-y-0 -left-1 z-(--z-sticky) w-2 cursor-col-resize touch-none hover:bg-accent focus-visible:-outline-offset-2 pointer-coarse:-left-3 pointer-coarse:w-6"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={drag}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        change(value + (event.key === 'ArrowLeft' ? step : -step));
      }}
    />
  );
}
