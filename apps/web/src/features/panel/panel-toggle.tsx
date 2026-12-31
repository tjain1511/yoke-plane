import type { Session } from '@yoke/contracts';
import { cn, IconButton, TabMark, Tooltip } from '@yoke/ui';
import { PanelRight } from 'lucide-react';
import { type RefObject, useId } from 'react';
import type { Timeline } from '../chat/timeline.ts';
import { PANEL_TABS } from './panel-tabs.ts';
import { useMarks } from './use-marks.ts';
import type { Panel } from './use-panel.ts';

interface PanelToggleProps {
  org: string;
  session: Session;
  timeline: Timeline;
  panel: Panel;
  /** Of the panel. */
  panelId: string;
  ref: RefObject<HTMLButtonElement | null>;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** Opens and closes the panel of a session. The only trace of it while it is closed, so it says what is new there. */
export function PanelToggle({ org, session, timeline, panel, panelId, ref }: PanelToggleProps) {
  const marks = useMarks(org, session, timeline);
  const descriptionId = useId();
  const reasons = PANEL_TABS.flatMap(({ tab, name }) => {
    const mark = marks[tab];
    return mark ? [`${name}: ${lowerFirst(mark.label)}`] : [];
  });
  const isOpen = panel.place !== null;
  return (
    <>
      <Tooltip
        side="bottom"
        content={
          reasons.length === 0 ? (
            'Session panel'
          ) : (
            <span className="grid gap-1">
              {reasons.map((reason) => (
                <span key={reason}>{reason}</span>
              ))}
            </span>
          )
        }
      >
        <IconButton
          ref={ref}
          label="Session panel"
          className={cn('size-8', isOpen && 'lg:bg-accent')}
          {...(!panel.beside && { 'aria-haspopup': 'dialog' as const })}
          {...(reasons.length > 0 && { 'aria-describedby': descriptionId })}
          aria-expanded={isOpen}
          aria-controls={isOpen ? panelId : undefined}
          onClick={isOpen ? panel.close : panel.open}
        >
          <span className="relative">
            <PanelRight aria-hidden />
            {reasons.length > 0 && <TabMark mark />}
          </span>
        </IconButton>
      </Tooltip>
      <span id={descriptionId} hidden>
        {reasons.join('. ')}
      </span>
    </>
  );
}
