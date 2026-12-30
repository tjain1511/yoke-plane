import type { Session } from '@yoke/contracts';
import {
  BusyMark,
  cn,
  IconButton,
  Sheet,
  SheetContent,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useMediaQuery,
} from '@yoke/ui';
import { useIsFetching } from '@tanstack/react-query';
import { Maximize2, Minimize2, RefreshCw, X } from 'lucide-react';
import { type PointerEvent, type ReactNode, type RefObject, useMemo, useState } from 'react';
import { useOutputs, useRefreshWorkspace, workspaceKey } from '../../api/workspace-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useOrg } from '../shell/org-context.ts';
import { ChangesView } from './changes-view.tsx';
import { FilesView, type Opened } from './files-view.tsx';
import { HistoryView } from './history-view.tsx';
import { OutputsView } from './outputs-view.tsx';
import { Failed, LoadingRows } from './parts.tsx';
import type { Go } from './use-place.ts';
import { useViewPreferences, WIDTH } from './view-preferences.ts';
import { WorkspaceContext, type WorkspaceContextValue } from './workspace-context.ts';
import { type Place, type View, VIEWS } from './workspace-search.ts';
import { VIEW_NAMES } from './workspace-texts.ts';

/** From here on there is room for it beside the conversation. */
const BESIDE = '(min-width: 64rem)';

export interface WorkspacePanelProps {
  /** For `aria-controls` of the button that shows and hides it. */
  id: string;
  org: string;
  session: Session;
  access: SessionAccess;
  place: Place;
  /** It has the whole page. */
  wide: boolean;
  go: Go;
  onWideChange: (wide: boolean) => void;
  mention: WorkspaceContextValue['mention'];
  openTerminal: WorkspaceContextValue['openTerminal'];
  /** Gets the focus back when it closes. */
  toggle: RefObject<HTMLButtonElement | null>;
}

/** The files, changes, history and outputs of a session: beside the conversation, or above it on a small screen. */
export default function WorkspacePanel(props: WorkspacePanelProps) {
  const { id, wide, go, onWideChange, toggle } = props;
  const { me } = useOrg();
  const beside = useMediaQuery(BESIDE);
  const [preferences, prefer] = useViewPreferences(me.user.id);
  const close = () => {
    go(null);
  };
  if (!beside) {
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
          className="w-full max-w-none bg-background"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            toggle.current?.focus();
          }}
        >
          <SheetTitle className="sr-only">Workspace</SheetTitle>
          <Views
            {...props}
            mention={closing(props.mention)}
            openTerminal={closing(props.openTerminal)}
            preferences={preferences}
            prefer={prefer}
          />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <section
      id={id}
      aria-label="Workspace"
      className={cn(
        'relative flex min-h-0 min-w-0 shrink-0 animate-enter-right flex-col border-l border-border bg-background',
        wide && 'flex-1 border-l-0',
      )}
      {...(!wide && { style: { width: `${String(preferences.width)}%` } })}
    >
      {!wide && (
        <WidthHandle
          width={preferences.width}
          onChange={(width) => {
            prefer({ width });
          }}
        />
      )}
      <h2 className="sr-only">Workspace</h2>
      <Views
        {...props}
        preferences={preferences}
        prefer={prefer}
        actions={
          <>
            <IconButton
              label={wide ? 'Show the conversation beside it' : 'Use the whole page'}
              className="size-7"
              onClick={() => {
                onWideChange(!wide);
              }}
            >
              {wide ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
            </IconButton>
            <IconButton
              label="Close the workspace"
              className="size-7"
              onClick={() => {
                close();
                toggle.current?.focus();
              }}
            >
              <X aria-hidden />
            </IconButton>
          </>
        }
      />
    </section>
  );
}

function Views({
  org,
  session,
  access,
  place,
  go,
  mention,
  openTerminal,
  preferences,
  prefer,
  actions,
}: WorkspacePanelProps & Pick<WorkspaceContextValue, 'preferences' | 'prefer'> & { actions?: ReactNode }) {
  const outputs = useOutputs(org, session.id);
  const refresh = useRefreshWorkspace(org, session.id);
  const isReading = useIsFetching({ queryKey: workspaceKey(org, session.id) }) > 0;
  const [opened, setOpened] = useState<Opened>(new Map());
  const { data } = outputs;
  const value = useMemo<WorkspaceContextValue | null>(
    () =>
      data === undefined
        ? null
        : { org, session, access, outputs: data, place, go, preferences, prefer, mention, openTerminal },
    [data, org, session, access, place, go, preferences, prefer, mention, openTerminal],
  );
  const { view } = place;
  return (
    <Tabs
      value={view}
      className="flex min-h-0 flex-1 flex-col gap-0"
      onValueChange={(next) => {
        go({ view: next as View, repository: place.repository });
      }}
    >
      <div
        className={cn(
          'flex shrink-0 items-center gap-1 border-b border-border px-3 py-2',
          // The button that closes a sheet is in its corner.
          !actions && 'pr-14',
        )}
      >
        <TabsList aria-label="Workspace" className="min-w-0">
          {VIEWS.map((one) => (
            <TabsTrigger key={one} value={one} className="max-sm:px-2">
              {VIEW_NAMES[one]}
            </TabsTrigger>
          ))}
        </TabsList>
        <IconButton
          label="Read again"
          className="ml-auto size-7"
          aria-disabled={isReading}
          onClick={() => {
            if (!isReading) void refresh();
          }}
        >
          {isReading ? <BusyMark /> : <RefreshCw aria-hidden />}
        </IconButton>
        {actions}
      </div>
      <TabsContent
        value={view}
        tabIndex={-1}
        className="@container flex min-h-0 flex-1 flex-col rounded-none outline-none"
      >
        {value ? (
          <WorkspaceContext value={value}>
            {view === 'files' && <FilesView opened={opened} onOpened={setOpened} />}
            {view === 'changes' && <ChangesView />}
            {view === 'history' && <HistoryView />}
            {view === 'outputs' && <OutputsView />}
          </WorkspaceContext>
        ) : outputs.isError ? (
          <Failed title="The workspace could not be opened" query={outputs} />
        ) : (
          <LoadingRows label="Opening the workspace" />
        )}
      </TabsContent>
    </Tabs>
  );
}

/** Changes the width by dragging, or with the arrow keys. */
function WidthHandle({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const inRange = (next: number) => Math.min(WIDTH.largest, Math.max(WIDTH.smallest, next));
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const page = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
    if (!page || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    onChange(inRange(Math.round(((page.right - event.clientX) / page.width) * 100)));
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Width of the workspace"
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={WIDTH.smallest}
      aria-valuemax={WIDTH.largest}
      className="absolute inset-y-0 -left-1 z-(--z-sticky) w-2 cursor-col-resize touch-none hover:bg-accent focus-visible:-outline-offset-2 pointer-coarse:-left-3 pointer-coarse:w-6"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={drag}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        onChange(inRange(width + (event.key === 'ArrowLeft' ? WIDTH.step : -WIDTH.step)));
      }}
    />
  );
}
