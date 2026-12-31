import type { PointerEvent } from 'react';
import { PANEL_WIDTH } from '../workspace/view-preferences.ts';

interface WidthHandleProps {
  /** In rem. */
  value: number;
  onChange: (value: number) => void;
}

/** At the edge of the panel. Changes its width by dragging, or with the arrow keys. */
export function WidthHandle({ value, onChange }: WidthHandleProps) {
  const { smallest, largest } = PANEL_WIDTH;
  const change = (next: number) => {
    onChange(Math.min(largest, Math.max(smallest, next)));
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const { currentTarget: handle, pointerId, clientX } = event;
    const panel = handle.parentElement?.getBoundingClientRect();
    if (!panel || !handle.hasPointerCapture(pointerId)) return;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (rem > 0) change(Math.round((panel.right - clientX) / rem));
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
        change(value + (event.key === 'ArrowLeft' ? 1 : -1));
      }}
    />
  );
}
