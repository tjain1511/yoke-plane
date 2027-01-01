import type { Session } from '@yoke/contracts';
import {
  BusyMark,
  cn,
  IconButton,
  IconTabsList,
  IconTabsTrigger,
  Sheet,
  SheetContent,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@yoke/ui';
import { useIsFetching } from '@tanstack/react-query';
import { Maximize2, Minimize2, RefreshCw, X } from 'lucide-react';
import {
  type Dispatch,
  lazy,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  Suspense,
  useState,
} from 'react';
import { useRefreshWorkspace, workspaceKey } from '../../api/workspace-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import type { Timeline } from '../chat/timeline.ts';
import { FreshPullRequests } from '../git/fresh-pull-requests.tsx';
import { useOrg } from '../shell/org-context.ts';
import type { Opened } from '../workspace/files-view.tsx';
import { LoadingRows } from '../workspace/parts.tsx';
import { useViewPreferences } from '../workspace/view-preferences.ts';
import type { WorkspaceContextValue } from '../workspace/workspace-context.ts';
import type { Place } from '../workspace/workspace-search.ts';
import { ActivityView } from '../background/activity-view.tsx';
import { AccessView } from './access-view.tsx';
import { Overview } from './overview.tsx';
import { isForReading, PANEL_TABS, type PanelTab, tabOf } from './panel-tabs.ts';
import { type Mark, useMarks } from './use-marks.ts';
import type { Panel } from './use-panel.ts';
import { WidthHandle } from './width-handle.tsx';

/** With all of its viewers, which a conversation does without. */
const WorkspaceViews = lazy(() => import('../workspace/workspace-views.tsx'));

export interface SessionPanelProps {
  /** For `aria-controls` of the button that opens it. */
  id: string;
  org: string;
  session: Session;
  access: SessionAccess;
  timeline: Timeline;
  /** Whether a turn is queued, running or waiting for an approval. The machine is not idle then. */
  isBusy: boolean;
  panel: Panel;
  mention: WorkspaceContextValue['mention'];
  openTerminal: WorkspaceContextValue['openTerminal'];
  /** Gets the focus back when the panel closes. */
  toggle: RefObject<HTMLButtonElement | null>;
}

/**
 * Everything about a session that is not its conversation: beside it, or on a small screen a sheet over it.
 * Nothing is left of it while it is closed. The header has the button that opens it.
 */
export function SessionPanel(props: SessionPanelProps) {
  const { id, panel, toggle } = props;
  const { beside, place, wide, setWide, close } = panel;
  const [opened, setOpened] = useState<Opened>(new Map());
  const [preferences, prefer] = useViewPreferences(useOrg().me.user.id);
  if (!place) return null;
  const shared = { ...props, opened, onOpened: setOpened, preferences, prefer, place };
  if (beside) {
    return (
      <aside
        id={id}
        aria-label="Session panel"
        className={cn(
          'group/panel relative flex min-h-0 animate-enter-right border-l border-border bg-panel',
          wide ? 'min-w-0 flex-1 border-l-0' : 'shrink-0',
        )}
        // The conversation keeps enough to be read.
        {...(!wide && { style: { width: `min(${String(preferences.panelRem)}rem, 100% - 20rem)` } })}
      >
        {!wide && (
          <WidthHandle
            value={preferences.panelRem}
            onChange={(panelRem) => {
              prefer({ panelRem });
            }}
          />
        )}
        <Contents
          {...shared}
          actions={
            <>
              {(wide || isForReading(place)) && (
                <IconButton
                  label={wide ? 'Show the conversation beside it' : 'Use the whole page'}
                  // A preview has a button for the full screen, which does more.
                  className={cn('size-7', !wide && 'group-has-data-full-screen/panel:hidden')}
                  onClick={() => {
                    setWide(!wide);
                  }}
                >
                  {wide ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
                </IconButton>
              )}
              <IconButton
                label="Hide the panel"
                className="size-7"
                onClick={() => {
                  close();
                  // This button goes away with the panel.
                  toggle.current?.focus();
                }}
              >
                <X aria-hidden />
              </IconButton>
            </>
          }
        />
      </aside>
    );
  }
  // Both lead to what the sheet covers.
  const closing = (open: ((path: string) => void) | null) =>
    open &&
    ((path: string) => {
      close();
      open(path);
    });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        id={id}
        aria-describedby={undefined}
        fromBelowOnPhone
        className="w-full max-w-none bg-panel sm:max-w-2xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          toggle.current?.focus();
        }}
      >
        <SheetTitle className="sr-only">Session panel</SheetTitle>
        {/* The button that closes the sheet is in its corner, and the tabs are as high as it is. */}
        <Contents
          {...shared}
          barClassName="gap-0 pt-2 pr-13 pl-0 pointer-coarse:pt-1"
          mention={closing(props.mention)}
          openTerminal={closing(props.openTerminal)}
        />
      </SheetContent>
    </Sheet>
  );
}

interface ContentsProps extends SessionPanelProps {
  opened: Opened;
  onOpened: Dispatch<SetStateAction<Opened>>;
  preferences: WorkspaceContextValue['preferences'];
  prefer: WorkspaceContextValue['prefer'];
  place: Place;
  /** At the end of the row with the tabs. */
  actions?: ReactNode;
  barClassName?: string;
}

/** The tabs, and below them the one that is chosen. */
function Contents({
  preferences,
  prefer,
  org,
  session,
  access,
  timeline,
  isBusy,
  panel,
  mention,
  openTerminal,
  opened,
  onOpened,
  place,
  actions,
  barClassName,
}: ContentsProps) {
  const { go, show } = panel;
  const { repositorySeq } = timeline;
  const marks: Partial<Record<PanelTab, Mark>> = useMarks(org, session, timeline);
  const tab = tabOf(place.view);
  // The changes have a button that asks the machine too, for those who may.
  const canReadAgain =
    tab === 'files' ||
    tab === 'overview' ||
    place.view === 'history' ||
    (tab === 'changes' && access !== 'write');
  const views = (
    <Suspense fallback={<LoadingRows label="Opening the workspace" />}>
      <WorkspaceViews
        {...{ org, session, access, isBusy, repositorySeq, place, go, preferences, prefer }}
        {...{ mention, openTerminal, opened, onOpened }}
      />
    </Suspense>
  );
  const { name } = PANEL_TABS.find((one) => one.tab === tab) ?? { name: '' };
  return (
    <Tabs
      value={tab}
      // Only what somebody chooses opens, not every tab that the focus passes.
      activationMode="manual"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-0"
      onValueChange={(next) => {
        show(next as PanelTab);
      }}
    >
      <div className={cn('flex shrink-0 items-center gap-2 border-b border-border px-2', barClassName)}>
        <div className="@container/tabs min-w-0 flex-1">
          <IconTabsList aria-label="Session panel">
            {PANEL_TABS.map(({ tab, name, icon }) => (
              <IconTabsTrigger
                key={tab}
                value={tab}
                icon={icon}
                mark={marks[tab]?.mark}
                markLabel={marks[tab]?.label}
              >
                {name}
              </IconTabsTrigger>
            ))}
          </IconTabsList>
        </div>
        {/*
          Beside the conversation there is always room for all of them, so that none moves when another tab is
          opened. A sheet has only one, and on a phone the name of the tab needs the room.
        */}
        <div
          className={cn(
            'flex shrink-0 items-center justify-end [&_button]:text-muted-foreground [&_button:hover]:text-foreground',
            actions && 'w-21 pointer-coarse:w-33',
          )}
        >
          {canReadAgain && <ReadAgain org={org} sessionId={session.id} />}
          {actions}
        </div>
      </div>
      <TabsContent
        value={tab}
        tabIndex={-1}
        className="@container relative flex min-h-0 min-w-0 flex-1 flex-col rounded-none outline-none"
      >
        <h2 className="sr-only">{name}</h2>
        {tab === 'overview' ? (
          place.turn && place.activity ? (
            <ActivityView
              key={`${place.turn} ${place.activity}`}
              {...{ org, session, access, timeline, openTerminal }}
              turnId={place.turn}
              activityId={place.activity}
              onBack={() => {
                go({ view: 'overview' });
              }}
            />
          ) : place.view === 'outputs' && place.artifact !== undefined ? (
            views
          ) : (
            <Overview
              {...{ org, session, access, timeline, isBusy }}
              onOpenArtifact={(artifact) => {
                go({ view: 'outputs', artifact });
              }}
            />
          )
        ) : tab === 'access' ? (
          <AccessView machineStatus={session.machine?.status ?? null} />
        ) : tab === 'changes' ? (
          <Tabs
            value={place.view}
            className="flex min-h-0 flex-1 flex-col gap-0"
            onValueChange={(view) => {
              go({ view: view as 'changes' | 'history', repository: place.repository });
            }}
          >
            <div className="shrink-0 border-b border-border px-3 py-2">
              <TabsList aria-label="Changes" className="bg-border/60 dark:bg-muted">
                <TabsTrigger value="changes">Changed files</TabsTrigger>
                <TabsTrigger value="history">Commits</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent
              value={place.view}
              tabIndex={-1}
              className="flex min-h-0 flex-1 flex-col rounded-none outline-none"
            >
              {views}
            </TabsContent>
          </Tabs>
        ) : (
          views
        )}
        <FreshPullRequests {...{ org, session, access, isBusy }} />
      </TabsContent>
    </Tabs>
  );
}

function ReadAgain({ org, sessionId }: { org: string; sessionId: string }) {
  const refresh = useRefreshWorkspace(org, sessionId);
  const isReading = useIsFetching({ queryKey: workspaceKey(org, sessionId) }) > 0;
  return (
    <IconButton
      label="Read again"
      className="size-7"
      aria-disabled={isReading}
      onClick={() => {
        if (!isReading) void refresh();
      }}
    >
      {isReading ? <BusyMark /> : <RefreshCw aria-hidden />}
    </IconButton>
  );
}
