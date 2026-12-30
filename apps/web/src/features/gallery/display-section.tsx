import { MachineStatus, SessionState, type MachineView, TurnStatus } from '@yoke/contracts';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  CodeBlock,
  cn,
  CollapsibleCard,
  CopyButton,
  Countdown,
  EmptyState,
  ErrorState,
  JsonView,
  Kbd,
  LoadingLine,
  LoadingRows,
  Progress,
  RelativeTime,
  ScrollArea,
  Separator,
  Skeleton,
  Spinner,
  sessionStatus,
  SessionStatusBadge,
  SessionStatusGlyph,
  StatusBadge,
  StatusDot,
  StatusGlyph,
  StatusText,
} from '@yoke/ui';
import { MessagesSquare } from 'lucide-react';
import { useState } from 'react';
import { ConversationSkeleton } from '../chat/chat-skeleton.tsx';
import { WorkAtRisk } from '../sessions/work-at-risk.tsx';
import { Columns, Row, Specimen } from './specimen.tsx';

const BADGES = ['default', 'secondary', 'outline', 'info', 'success', 'warning', 'destructive'] as const;

export function DisplaySection() {
  return (
    <Columns>
      <Specimen title="Card">
        <Card>
          <CardHeader>
            <CardTitle as="h4">Fix the login redirect</CardTitle>
            <CardDescription>Started by Ada Lovelace 5 minutes ago</CardDescription>
          </CardHeader>
          <CardContent>The machine is running and the last turn completed.</CardContent>
          <CardFooter>
            <Button size="sm">Open</Button>
            <Button size="sm" variant="outline">
              Details
            </Button>
          </CardFooter>
        </Card>
      </Specimen>
      <Specimen title="Badge">
        <Row>
          {BADGES.map((variant) => (
            <Badge key={variant} variant={variant}>
              {variant}
            </Badge>
          ))}
        </Row>
      </Specimen>
      <Specimen title="Avatar">
        <Row>
          <Avatar name="Ada Lovelace" size="sm" />
          <Avatar name="Ada Lovelace" />
          <Avatar name="Grace" size="lg" />
        </Row>
      </Specimen>
      <Specimen title="Keyboard hint, separator">
        <Row>
          <span className="inline-flex items-center gap-1">
            <Kbd>Shift</Kbd>
            <Kbd>Enter</Kbd>
          </span>
          <div className="flex h-5 items-center gap-3">
            <span>Before</span>
            <Separator orientation="vertical" />
            <span>After</span>
          </div>
        </Row>
        <Separator />
      </Specimen>
      <Specimen title="Spinner and skeleton">
        <Row>
          <Spinner />
          <Spinner label="Loading sessions" className="size-6" />
          <LoadingLine>Asking the machine</LoadingLine>
          <LoadingLine glyph="cloning" detail={<span className="tabular-nums">40%</span>}>
            Cloning acme/shop
          </LoadingLine>
        </Row>
        <LoadingRows label="Loading a list, as an example" icon />
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 rounded-full" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="w-2/3" />
            <Skeleton className="w-1/3" />
          </div>
        </div>
      </Specimen>
      <Specimen title="Conversation on its way">
        <div className="flex h-96 rounded-lg border border-border">
          <ConversationSkeleton label="Loading an example" />
        </div>
      </Specimen>
      <Specimen title="Scroll area">
        <ScrollArea label="Log lines" className="h-28 rounded-lg border border-border">
          <ul className="grid gap-1 p-3 font-mono text-xs">
            {Array.from({ length: 20 }, (_, index) => (
              <li key={index}>line {index + 1}</li>
            ))}
          </ul>
        </ScrollArea>
      </Specimen>
    </Columns>
  );
}

export function FeedbackSection() {
  return (
    <div className="grid gap-8">
      <Columns>
        <Specimen title="Alert">
          <Alert title="Maintenance tonight">Sessions pause between 02:00 and 02:15.</Alert>
          <Alert variant="success" title="Connector added" />
          <Alert
            variant="warning"
            title="This machine expires soon"
            action={
              <Button size="sm" variant="outline">
                Extend
              </Button>
            }
          >
            Push your work to keep it.
          </Alert>
          <Alert variant="destructive" title="The machine failed to start">
            The provider had no capacity. Your message is saved.
          </Alert>
        </Specimen>
        <Specimen title="Progress">
          <Progress label="Restoring files" value={0} />
          <Progress label="Restoring files, partly done" value={45} />
          <Progress label="Restoring files, done" value={100} />
          <Progress label="Connecting" value={null} />
        </Specimen>
      </Columns>
      <Columns>
        <Specimen title="Empty state">
          <EmptyState
            headingAs="h4"
            icon={MessagesSquare}
            title="No sessions yet"
            description="A session is a conversation with an agent on its own machine."
            action={<Button>New chat</Button>}
          />
        </Specimen>
        <Specimen title="Error state">
          <ErrorState headingAs="h4" message="The sessions could not be loaded." onRetry={() => undefined} />
          <ErrorState
            headingAs="h4"
            title="Trying again"
            message="One moment."
            onRetry={() => undefined}
            retrying
          />
        </Specimen>
      </Columns>
    </div>
  );
}

const TOOL_ARGUMENTS = {
  repository: 'yoke/plane',
  limit: 20,
  draft: false,
  assignee: null,
  labels: ['bug', 'login'],
  filter: { state: 'open', updated: { after: '2026-12-01' } },
};

const MACHINES = [
  { state: 'starting', text: 'Starting' },
  { state: 'awake', text: 'Awake' },
  { state: 'stopping', text: 'Falling asleep' },
  { state: 'asleep', text: 'Asleep' },
  { state: 'off', text: 'Off' },
  { state: 'broken', text: 'Broken' },
] as const;

const GLYPHS = [
  { state: 'starting', text: 'The machine is starting', tone: 'text-muted-foreground' },
  { state: 'queued', text: 'Queued', tone: 'text-muted-foreground' },
  { state: 'tool', text: 'Running', tone: 'text-info' },
  { state: 'working', text: 'Working', tone: 'text-muted-foreground' },
  { state: 'cloning', text: 'Cloning acme/shop', tone: 'text-muted-foreground' },
] as const;

const EXPIRING: MachineView = {
  generation: 1,
  status: 'running',
  createdAt: null,
  lifetimeDeadlineAt: null,
  idleDeadlineAt: null,
  working: false,
  willLoseWork: true,
  failure: null,
};

const COMBINATIONS = [
  ['awaiting_approval', 'running'],
  ['failed', 'running'],
  ['working', 'running'],
  ['background', 'running'],
  ['queued', 'paused'],
  ['idle', 'running'],
  ['queued', 'booting'],
  ['idle', 'resuming'],
  ['idle', 'pausing'],
  ['idle', 'paused'],
  ['idle', 'destroying'],
  ['idle', 'destroyed'],
  ['idle', 'failed'],
] as const;
const SESSION_STATUSES = [
  ...COMBINATIONS.map(([state, status]) => sessionStatus({ state, machine: { status } })),
  sessionStatus({ state: 'idle', machine: null }),
];
const UNREAD = sessionStatus({ state: 'idle', machine: { status: 'paused' } });

export function SessionSection() {
  const [start] = useState(Date.now);
  return (
    <Columns>
      <Specimen title="The one status of a session">
        <Row>
          {SESSION_STATUSES.map((status) => (
            <SessionStatusBadge key={status.detail} status={status} />
          ))}
        </Row>
        <Row>
          {SESSION_STATUSES.map((status) => (
            <SessionStatusGlyph key={status.detail} status={status} size="md" />
          ))}
          <SessionStatusGlyph unread status={UNREAD} size="md" />
        </Row>
      </Specimen>
      <Specimen title="What the agent does">
        <Row>
          {SessionState.options.map((state) => (
            <StatusBadge key={state} kind="session" status={state} />
          ))}
        </Row>
      </Specimen>
      <Specimen title="Machine status">
        <Row>
          {MachineStatus.options.map((status) => (
            <StatusBadge key={status} kind="machine" status={status} />
          ))}
        </Row>
      </Specimen>
      <Specimen title="Turn status">
        <Row>
          {TurnStatus.options.map((status) => (
            <StatusBadge key={status} kind="turn" status={status} />
          ))}
        </Row>
        <Row>
          <StatusDot kind="machine" status="running" />
          <StatusDot kind="turn" status="running" />
          <StatusDot kind="machine" status="failed" />
        </Row>
      </Specimen>
      <Specimen title="The machine">
        {(['md', 'sm'] as const).map((size) => (
          <Row key={size}>
            {MACHINES.map(({ state, text }) => (
              <span key={state} className="inline-flex items-center gap-2">
                <StatusGlyph state={state} size={size} />
                {text}
              </span>
            ))}
          </Row>
        ))}
      </Specimen>
      <Specimen title="Status in motion">
        {(['md', 'sm'] as const).map((size) => (
          <Row key={size}>
            {GLYPHS.map(({ state, text, tone }) => (
              <span key={state} className={cn('inline-flex items-center gap-2', tone)}>
                <StatusGlyph state={state} size={size} />
                <StatusText>{text}</StatusText>
              </span>
            ))}
          </Row>
        ))}
      </Specimen>
      <Specimen title="Work at risk">
        <Row>
          <WorkAtRisk
            machine={{ ...EXPIRING, lifetimeDeadlineAt: new Date(start + 42 * 60_000).toISOString() }}
          />
        </Row>
      </Specimen>
      <Specimen title="Countdown">
        <Countdown label="Expires in" deadline={start + 6.5 * 86_400_000} />
        <Countdown label="Expires in" deadline={start + 3 * 3_600_000} />
        <Countdown label="Expires in" deadline={start + 4 * 60_000} />
        <Countdown label="Expires in" deadline={start - 1000} expiredLabel="Expired" />
      </Specimen>
      <Specimen title="Relative time">
        <Row>
          <RelativeTime value={start - 2 * 60_000} />
          <RelativeTime value={start - 26 * 3_600_000} />
        </Row>
      </Specimen>
      <Specimen title="Collapsible card">
        <CollapsibleCard summary="Closed">Details</CollapsibleCard>
        <CollapsibleCard summary="Open" defaultOpen>
          Details, shown on request.
        </CollapsibleCard>
      </Specimen>
      <Specimen title="Copy button">
        <Row>
          <code className="font-mono text-xs">019b6c1e-7f3a</code>
          <CopyButton value="019b6c1e-7f3a" label="Copy session ID" />
        </Row>
      </Specimen>
      <Specimen title="Code block">
        <CodeBlock
          title="login.ts"
          code={
            "export function redirectAfterLogin(target: string | null) {\n  // Only paths on this site are allowed, so a crafted link cannot send people elsewhere.\n  return target?.startsWith('/') ? target : '/';\n}"
          }
        />
        <CodeBlock
          title="Output, wrapped"
          wrap
          code="Error: connect ECONNREFUSED 10.0.0.12:5432 while running the integration tests against the database"
        />
      </Specimen>
      <Specimen title="JSON view">
        <JsonView title="Arguments" value={TOOL_ARGUMENTS} />
      </Specimen>
    </Columns>
  );
}
