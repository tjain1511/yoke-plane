import type { Session } from '@yoke/contracts';
import {
  BusyMark,
  cn,
  IconButton,
  RailTabsList,
  RailTabsTrigger,
  Sheet,
  SheetContent,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@yoke/ui';
import { useIsFetching } from '@tanstack/react-query';
import { Maximize2, Minimize2, PanelRightClose, RefreshCw } from 'lucide-react';
import {
  type Dispatch,
  lazy,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  Suspense,
  useRef,
  useState,
} from 'react';
import { useRefreshWorkspace, workspaceKey } from '../../api/workspace-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import type { Timeline } from '../chat/timeline.ts';
import { FreshPullRequests } from '../git/fresh-pull-requests.tsx';
import { useOrg } from '../shell/org-context.ts';
import type { Opened } from '../workspace/files-view.tsx';
import { LoadingRows } from '../workspace/parts.tsx';
import { useViewPreferences, type ViewPreferences } from '../workspace/view-preferences.ts';
import type { WorkspaceContextValue } from '../workspace/workspace-context.ts';
import type { Place } from '../workspace/workspace-search.ts';
import { AccessView } from './access-view.tsx';
import { Overview } from './overview.tsx';
import { isForReading, PANEL_TABS, type PanelTab, tabOf } from './panel-tabs.ts';
import { type Mark, useMarks } from './use-marks.ts';
import type { Panel } from './use-panel.ts';
import { WidthHandle } from './width-handle.tsx';

/** With all of its viewers, which a conversation does without. */
const WorkspaceViews = lazy(() => import('../workspace/workspace-views.tsx'));

export interface SessionPanelProps {
  /** For `aria-controls` of the button that opens it on a small screen. */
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
  /** Gets the focus back when the sheet closes. */
  toggle: RefObject<HTMLButtonElement | null>;
}

/**
 * Everything about a session that is not its conversation. Beside it, with its tabs always at the edge of the
 * page, or on a small screen a sheet over it.
 */
export function SessionPanel(props: SessionPanelProps) {
  const { id, panel, toggle } = props;
  const { beside, place, show, close } = panel;
  const [opened, setOpened] = useState<Opened>(new Map());
  const [preferences, prefer] = useViewPreferences(useOrg().me.user.id);
  const body = { ...props, opened, onOpened: setOpened, preferences, prefer };
  if (beside) return <Beside {...body} />;
  if (!place) return null;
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
        className="w-full max-w-none bg-background sm:max-w-2xl max-sm:border-l-0 max-sm:data-[state=closed]:animate-slide-out-bottom max-sm:data-[state=open]:animate-slide-in-bottom"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          toggle.current?.focus();
        }}
      >
        <SheetTitle className="sr-only">Session panel</SheetTitle>
        <Tabs
          value={tabOf(place.view)}
          activationMode="manual"
          className="flex min-h-0 flex-1 flex-col gap-0"
          onValueChange={(tab) => {
            show(tab as PanelTab);
          }}
        >
          {/* The button that closes the sheet is in its corner. */}
          <PanelTabs {...props} className="border-b border-border pr-13 pl-2" />
          <Body
            {...body}
            place={place}
            mention={closing(props.mention)}
            openTerminal={closing(props.openTerminal)}
          />
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

interface PanelBodyProps extends SessionPanelProps {
  opened: Opened;
  onOpened: Dispatch<SetStateAction<Opened>>;
  preferences: WorkspaceContextValue['preferences'];
  prefer: WorkspaceContextValue['prefer'];
}

/** With the column of the tabs, which is as wide as `RailTabsList`. The conversation keeps enough to read it. */
const withTabs = (place: Place, { width, lists }: ViewPreferences) =>
  `min(${isForReading(place) ? `${String(width)}%` : `${String(lists)}rem`} + 4.5rem, 100% - 20rem)`;

function Beside(props: PanelBodyProps) {
  const { panel, preferences } = props;
  const { place, wide, setWide, show, close } = panel;
  const tabs = useRef<HTMLDivElement>(null);
  const closeByHand = () => {
    const active = tabs.current?.querySelector<HTMLElement>('[role=tab][data-state=active]');
    close();
    // The button goes away with the panel. Its tab stays.
    active?.focus();
  };
  return (
    <aside
      aria-label="Session panel"
      className={cn('flex min-h-0 shrink-0 bg-background', wide && 'min-w-0 flex-1')}
      {...(place && !wide && { style: { width: withTabs(place, preferences) } })}
    >
      <Tabs
        // Nothing is chosen while it is closed.
        value={place ? tabOf(place.view) : ''}
        orientation="vertical"
        // Only what somebody chooses opens, not every tab that the focus passes.
        activationMode="manual"
        // The tabs come first for the keyboard, and stand at the edge, where they never move.
        className="flex min-h-0 min-w-0 flex-1 flex-row-reverse gap-0"
        onValueChange={(tab) => {
          show(tab as PanelTab);
        }}
      >
        <PanelTabs {...props} ref={tabs} onActive={closeByHand} className="border-l border-border" />
        {place && (
          <Body
            {...props}
            place={place}
            actions={
              <>
                {isForReading(place) && (
                  <IconButton
                    label={wide ? 'Show the conversation beside it' : 'Use the whole page'}
                    className="size-7"
                    onClick={() => {
                      setWide(!wide);
                    }}
                  >
                    {wide ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
                  </IconButton>
                )}
                <IconButton label="Hide the panel" className="size-7" onClick={closeByHand}>
                  <PanelRightClose aria-hidden />
                </IconButton>
              </>
            }
          />
        )}
      </Tabs>
    </aside>
  );
}

function PanelTabs({
  org,
  session,
  timeline,
  panel,
  ref,
  onActive,
  className,
}: SessionPanelProps & {
  ref?: RefObject<HTMLDivElement | null>;
  /** Somebody clicks on the tab that is open. */
  onActive?: () => void;
  className?: string;
}) {
  const marks: Partial<Record<PanelTab, Mark>> = useMarks(org, session, timeline);
  const active = panel.place && tabOf(panel.place.view);
  return (
    <RailTabsList ref={ref} aria-label="Session panel" className={className}>
      {PANEL_TABS.map(({ tab, name, icon }) => (
        <RailTabsTrigger
          key={tab}
          value={tab}
          icon={icon}
          mark={marks[tab]?.mark}
          markLabel={marks[tab]?.label}
          onMouseDown={(event) => {
            if (tab !== active || !onActive || event.button !== 0) return;
            event.preventDefault();
            onActive();
          }}
        >
          {name}
        </RailTabsTrigger>
      ))}
    </RailTabsList>
  );
}

function Body({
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
}: PanelBodyProps & { place: Place; actions?: ReactNode }) {
  const { beside, wide, go } = panel;
  const { repositorySeq } = timeline;
  const tab = tabOf(place.view);
  const size = isForReading(place) ? 'width' : 'lists';
  // The changes have a button that asks the machine too, for those who may.
  const canReadAgain =
    tab === 'files' ||
    tab === 'outputs' ||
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
  const bar = (title: ReactNode) => (
    <div className="flex min-h-12 shrink-0 items-center gap-1 border-b border-border py-2 pr-2 pl-4">
      {title}
      <span className="flex-1" />
      {canReadAgain && <ReadAgain org={org} sessionId={session.id} />}
      {actions}
    </div>
  );
  const { name } = PANEL_TABS.find((one) => one.tab === tab) ?? { name: '' };
  return (
    <TabsContent
      value={tab}
      tabIndex={-1}
      className={cn(
        '@container relative flex min-h-0 min-w-0 flex-1 flex-col rounded-none outline-none',
        beside && 'animate-enter-right',
        beside && !wide && 'border-l border-border',
      )}
    >
      {beside && !wide && <WidthHandle of={size} value={preferences[size]} onChange={prefer} />}
      {tab === 'changes' ? (
        <Tabs
          value={place.view}
          className="flex min-h-0 flex-1 flex-col gap-0"
          onValueChange={(view) => {
            go({ view: view as 'changes' | 'history', repository: place.repository });
          }}
        >
          {bar(
            <>
              <h2 className="sr-only">Changes</h2>
              <TabsList aria-label="Changes" className="-ml-1">
                <TabsTrigger value="changes">Changed files</TabsTrigger>
                <TabsTrigger value="history">Commits</TabsTrigger>
              </TabsList>
            </>,
          )}
          <TabsContent
            value={place.view}
            tabIndex={-1}
            className="flex min-h-0 flex-1 flex-col rounded-none outline-none"
          >
            {views}
          </TabsContent>
        </Tabs>
      ) : (
        <>
          {/* On a small screen the tab above says it already. */}
          {actions || canReadAgain ? (
            bar(<h2 className="truncate text-sm font-semibold">{name}</h2>)
          ) : (
            <h2 className="sr-only">{name}</h2>
          )}
          {tab === 'overview' ? (
            <Overview {...{ org, session, access, timeline, isBusy }} />
          ) : tab === 'access' ? (
            <AccessView machineStatus={session.machine?.status ?? null} />
          ) : (
            views
          )}
        </>
      )}
      <FreshPullRequests {...{ org, session, access, isBusy }} />
    </TabsContent>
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
