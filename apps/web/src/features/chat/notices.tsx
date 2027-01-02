import type { BudgetScope, LimitHit, MachineView, PullRequest } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Button,
  MACHINE_STATUS_DISPLAY,
  StatusGlyph,
  type StatusGlyphState,
  StatusText,
} from '@yoke/ui';
import {
  ArrowRightLeft,
  ArrowUpFromLine,
  Coins,
  Cpu,
  FolderGit2,
  FolderMinus,
  FolderPlus,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  Info,
  type LucideIcon,
  Monitor,
  PackageCheck,
  Pause,
  Play,
  Plug,
  Power,
  RadioTower,
  RotateCw,
  Server,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { describeEnd } from '../../lib/end-reasons.ts';
import { formatBytes, formatDateTime, sentence } from '../../lib/format.ts';
import { CloneAgain } from '../git/repository-list.tsx';
import {
  checkedOut,
  CLONE_PROBLEMS,
  counted,
  needsAccount,
  progressText,
  repositoriesOf,
} from '../git/repositories.ts';
import { choiceLabel } from '../models/models.ts';
import { MODE_NAMES } from '../models/modes.ts';
import { EnableOffered, SignInHint } from '../machine-servers/servers-notice.tsx';
import { newsOf } from '../machine-servers/texts.ts';
import { providerTitle } from '../providers/providers.ts';
import { failedSource } from '../secrets/secrets.ts';
import { WakeAction } from '../machine/wake-action.tsx';
import { useOrg } from '../shell/org-context.ts';
import { limitName } from '../usage/limits.ts';
import { useOpenWorkspace } from '../workspace/open-workspace.ts';
import { useMachine } from '../connect/machine-context.ts';
import { isAllowed } from '../ports/port-texts.ts';
import { useChat } from './chat-context.ts';
import { NeededConnectionAction, ResourceAction, resourceText } from './resource-notice.tsx';
import { isUnderWay, type MachinePhase, type Notice } from './timeline.ts';
import { DeniedNote } from './tool-card.tsx';

const PHASE_ICONS: Record<MachinePhase, LucideIcon> = {
  start: Server,
  pause: Pause,
  resume: Play,
  end: Power,
};

const MACHINE_TEXTS: Record<MachineView['status'], string> = {
  requested: 'Requesting a machine…',
  provisioning: 'Creating the machine…',
  booting: 'The machine is starting…',
  running: 'The machine is ready.',
  pausing: 'Pausing the machine…',
  paused: 'The machine is paused. Its files are kept; a message wakes it up.',
  resuming: 'Waking the machine up…',
  destroying: 'Shutting the machine down…',
  destroyed: 'The machine was shut down and its files are gone. The next message starts a new one.',
  failed: 'The machine failed.',
};

/** What is left to say of a step whose end nobody reported, once the session is somewhere else. */
const NEVER_ENDED: Partial<Record<MachineView['status'], string>> = {
  requested: 'The machine did not start.',
  provisioning: 'The machine did not start.',
  booting: 'The machine did not start.',
  resuming: 'The machine did not wake up.',
  pausing: 'The machine was not paused: another one took its place.',
  destroying: 'The machine was shut down and its files are gone.',
};

export function NoticeView({ notice }: { notice: Notice }) {
  switch (notice.type) {
    case 'machine':
      return <MachineNotice phase={notice.phase} machine={notice.machine} />;
    case 'new_machine':
      return (
        <Divider label="New machine">
          Continued on a new machine: files from the previous one are gone
        </Divider>
      );
    case 'turn_failed':
      return <FailedTurn {...notice} />;
    case 'turn_interrupted':
      return <Line icon={Info}>{interruptText(notice)}</Line>;
    case 'denied':
      return <DeniedNote {...notice} />;
    case 'model_changed':
      return <ModelChanged {...notice} />;
    case 'mode_changed':
      return <ModeChanged {...notice} />;
    case 'moved':
      return (
        <Line icon={ArrowRightLeft}>
          {`Moved from ${providerTitle(notice.from)} to ${providerTitle(notice.to)}. Files on the old machine were not copied.`}
        </Line>
      );
    case 'cleared':
      return (
        <Divider label="Conversation cleared">
          Conversation cleared — the agent no longer remembers what is above
        </Divider>
      );
    case 'budget':
      return <BudgetNotice {...notice} />;
    case 'repository':
      return <RepositoryNotice {...notice} />;
    case 'resource':
      return (
        <Line icon={Plug}>
          {resourceText(notice)}
          {notice.problem && (
            <>
              {' '}
              <ResourceAction resource={notice.resource} />
            </>
          )}
        </Line>
      );
    case 'servers':
      return (
        <div className="grid gap-1">
          {newsOf(notice.servers).map(({ kind, text }) => (
            <Line key={text} icon={Plug}>
              {text}
              {kind === 'needs_sign_in' && <SignInHint servers={notice.servers} />}
              {kind === 'offered' && <EnableOffered servers={notice.servers} />}
            </Line>
          ))}
        </div>
      );
    case 'repository_added':
      return (
        <Line
          icon={FolderPlus}
        >{`Added ${notice.fullName}. The agent hears of it with the next message.`}</Line>
      );
    case 'repository_removed':
      return (
        <Line icon={FolderMinus}>
          {`Removed ${notice.fullName}. ${
            notice.deleteFiles ? 'Its files are deleted too.' : 'Its files stay on the machine.'
          }`}
        </Line>
      );
    case 'committed':
      return (
        <Line icon={GitCommitHorizontal}>
          {`Committed${notice.branch === null ? '' : ` to ${notice.branch}`}: ${notice.subject}`}
        </Line>
      );
    case 'pushed':
      return (
        <Line icon={ArrowUpFromLine}>
          {`Pushed ${notice.commits === 0 ? '' : `${counted(notice.commits, 'commit')} to `}${notice.branch}.`}
        </Line>
      );
    case 'pull_request':
      return <PullRequestNotice {...notice} />;
    case 'artifact':
      return <ArtifactNotice artifact={notice.artifact} />;
    case 'ports_opened':
      return <PortsNotice {...notice} />;
    case 'browser_opened':
      return <BrowserOpened {...notice} />;
    case 'browser_asked':
      return <BrowserAsked {...notice} />;
    case 'system':
      return <Line icon={Info}>{notice.text}</Line>;
  }
}

function ArtifactNotice({
  artifact: { id, title, bytes },
}: Pick<Extract<Notice, { type: 'artifact' }>, 'artifact'>) {
  const open = useOpenWorkspace();
  return (
    <Line icon={PackageCheck}>
      Kept{' '}
      {open ? (
        <button
          type="button"
          className="touch-target relative rounded-sm underline underline-offset-4 wrap-anywhere hover:text-foreground"
          onClick={() => {
            open({ view: 'outputs', artifact: id });
          }}
        >
          {title}
        </button>
      ) : (
        title
      )}{' '}
      ({formatBytes(bytes)}).
    </Line>
  );
}

const BUDGETS: Record<BudgetScope, string> = {
  organization: 'the cost budget of the organization for this month',
  project: 'the cost budget of this project for this month',
  user: 'your cost budget for this month',
};

function BudgetNotice({ scope, level, percent, resetsAt }: Extract<Notice, { type: 'budget' }>) {
  const reset = formatDateTime(resetsAt);
  return level === 'exceeded' ? (
    <Line icon={Coins} tone="text-destructive">
      {sentence(`${BUDGETS[scope]} is used up. No more turns with an API key start. It resets on ${reset}`)}
    </Line>
  ) : (
    <Line icon={Coins} tone="text-foreground">
      {`${String(percent)}% of ${BUDGETS[scope]} is used. It resets on ${reset}.`}
    </Line>
  );
}

const seconds = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

function RepositoryNotice(props: Extract<Notice, { type: 'repository' }>) {
  const { state, repository, problem, replaced, missingRef } = props;
  const { slug } = useOrg();
  const { session, access } = useChat();
  // What is left to do is known by the session: another try may have worked since.
  const now = repositoriesOf(session).find(({ id }) => id !== undefined && id === repository.id);
  const canRetry = access === 'write' && session.status === 'open' && now?.status === 'failed';
  const progress = progressText(props.progress);
  const at = checkedOut(repository);
  const name = at === null ? repository.fullName : `${repository.fullName} at ${at}`;
  if (state === 'cloning') {
    return (
      <Line icon={FolderGit2} busy="cloning">
        <StatusText>{`Cloning ${name}`}</StatusText>
        {progress !== null && <span className="tabular-nums">{` · ${progress}`}</span>}
      </Line>
    );
  }
  if (state === 'stopped') return <Line icon={FolderGit2}>{`Cloning ${name} was stopped.`}</Line>;
  if (state === 'failed') {
    return (
      <Line icon={TriangleAlert} tone="text-destructive">
        {`${name} could not be cloned. ${CLONE_PROBLEMS[problem ?? 'failed']}`}
        {needsAccount(problem) && (
          <>
            {' '}
            <Link
              to="/o/$orgSlug/settings/git"
              params={{ orgSlug: slug }}
              className="rounded-sm underline underline-offset-4"
            >
              Git accounts
            </Link>
          </>
        )}
        {canRetry && now.id !== undefined && (
          <span className="mt-2 grid gap-2">
            <CloneAgain org={slug} session={session} repositoryId={now.id} />
          </span>
        )}
      </Line>
    );
  }
  const took = props.seconds === null ? '' : ` in ${seconds.format(Math.max(1, props.seconds))} s`;
  return (
    <Line icon={FolderGit2}>
      {`${replaced ? 'Cloned again' : 'Cloned'}: ${name}${took}.`}
      {replaced && ' What was not pushed from the machine before is lost.'}
      {missingRef !== null && ` The branch ${missingRef} was never pushed, so it is not there any more.`}
    </Line>
  );
}

const PULL_REQUEST_CHANGES: Record<PullRequest['state'], string> = {
  open: 'was opened',
  merged: 'was merged',
  closed: 'was closed without a merge',
};

function PullRequestNotice({ before, pullRequest }: Extract<Notice, { type: 'pull_request' }>) {
  const { url, number, title, state } = pullRequest;
  return (
    <Line icon={GitPullRequest}>
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="rounded-sm underline underline-offset-4"
      >
        {`#${String(number)} ${title}`}
      </a>
      {state === 'open' && before !== null ? ' was opened again.' : ` ${PULL_REQUEST_CHANGES[state]}.`}
    </Line>
  );
}

/** A server started on the machine. */
function PortsNotice({ ports }: Extract<Notice, { type: 'ports_opened' }>) {
  const machine = useMachine();
  const access = machine?.ports.access.data;
  return (
    <div className="grid gap-1">
      {ports.map(({ port, process }) => {
        const listens = machine?.ports.listening.some((one) => one.port === port) ?? false;
        const canOpen = access?.page.available === true && listens && isAllowed(port, access.allowedPorts);
        return (
          <Line key={port} icon={RadioTower}>
            {`${process ?? 'A server'} listens on port ${String(port)}.`}
            {canOpen && (
              <Button
                variant="link"
                size="sm"
                aria-label={`Open port ${String(port)}`}
                className="ml-2 h-auto p-0 text-xs pointer-coarse:min-h-11"
                onClick={() => {
                  machine?.ports.visit(port);
                }}
              >
                Open
              </Button>
            )}
          </Line>
        );
      })}
    </div>
  );
}

/** A program on the machine, such as a sign-in of a command line, opened a page that nobody may be looking at. */
function BrowserOpened({ site }: Extract<Notice, { type: 'browser_opened' }>) {
  const openDesktop = useMachine()?.openDesktop;
  return (
    <Line icon={Globe}>
      {site === '' ? 'A page was opened on the desktop.' : `A page of ${site} was opened on the desktop.`}
      {openDesktop && (
        <Button
          variant="link"
          size="sm"
          className="ml-2 h-auto p-0 text-xs pointer-coarse:min-h-11"
          onClick={openDesktop}
        >
          Open desktop
        </Button>
      )}
    </Line>
  );
}

/** Stands out for as long as the agent waits. */
function BrowserAsked({ id, text }: Extract<Notice, { type: 'browser_asked' }>) {
  const { session } = useChat();
  const openDesktop = useMachine()?.openDesktop;
  const { machine } = session;
  if (machine?.status !== 'running' || machine.browser?.asked?.id !== id) {
    return <Line icon={Monitor}>{`The agent asked for help in the browser: ${text}`}</Line>;
  }
  return (
    <Alert
      title="The agent needs you in the browser"
      action={
        openDesktop && (
          <Button size="sm" onClick={openDesktop}>
            <Monitor aria-hidden />
            Open desktop
          </Button>
        )
      }
    >
      <span className="wrap-anywhere">{text}</span>
    </Alert>
  );
}

function ModeChanged({ permissionMode, reason }: Extract<Notice, { type: 'mode_changed' }>) {
  const { modes } = useChat();
  const name = permissionMode ?? modes?.defaultMode;
  const mode = name ? MODE_NAMES[name].toLowerCase() : 'default';
  return (
    <Line icon={ShieldCheck}>
      {reason === 'user'
        ? `Permission mode from the next turn on: ${mode}`
        : `The permission mode chosen before is not allowed any more. From here on: ${mode}`}
    </Line>
  );
}

function ModelChanged({ model, reasoningEffort, reason }: Extract<Notice, { type: 'model_changed' }>) {
  const { models } = useChat();
  const label = choiceLabel(models, { model, reasoningEffort });
  return (
    <Line icon={Cpu}>
      {reason === 'user'
        ? `Model changed to ${label}`
        : `The settings do not allow the chosen model any more. Model changed to ${label}`}
    </Line>
  );
}

function interruptText({ reason, backgroundOnly }: Extract<Notice, { type: 'turn_interrupted' }>): string {
  const platform = describeEnd(reason);
  if (platform && backgroundOnly) return `${platform.label}. What the agent had left running ended with it.`;
  return platform
    ? `This turn was stopped by the platform. ${platform.label}. ${platform.explanation}`
    : 'This turn was stopped.';
}

/** Between what was before and what is now. */
const Divider = ({ label, children }: { label: string; children: string }) => (
  <div role="separator" aria-label={label} className="flex items-center gap-3 text-xs">
    <span className="h-px flex-1 bg-border" />
    <span className="text-center text-muted-foreground">{children}</span>
    <span className="h-px flex-1 bg-border" />
  </div>
);

/** Moves only while the machine of the session is in this very step, whatever the line itself says. */
function MachineLine({ phase, machine }: { phase: MachinePhase; machine: MachineView }) {
  const now = useChat().session.machine;
  const reason = describeEnd(machine.failure);
  // While it is shut down as well: the reason is what matters, and it does not change any more.
  if (machine.status === 'failed' || (phase === 'end' && machine.failure !== null)) {
    return (
      <Line icon={TriangleAlert} tone="text-destructive">
        {reason
          ? `${reason.label}. ${reason.explanation}`
          : `${MACHINE_TEXTS.failed} ${machine.failure ?? ''}`}
      </Line>
    );
  }
  if (isUnderWay(machine)) {
    const text = MACHINE_TEXTS[machine.status];
    if (now?.generation === machine.generation && now.status === machine.status) {
      const { glyph } = MACHINE_STATUS_DISPLAY[machine.status];
      return (
        <Line icon={PHASE_ICONS[phase]} busy={glyph}>
          {glyph === 'starting' ? <StatusText>{text}</StatusText> : text}
        </Line>
      );
    }
    // The session can know more than the conversation, for a moment.
    if (now?.generation === machine.generation) return <MachineLine phase={phase} machine={now} />;
    const failed = phase === 'start' || phase === 'resume';
    return (
      <Line icon={failed ? TriangleAlert : PHASE_ICONS[phase]} {...(failed && { tone: 'text-destructive' })}>
        {NEVER_ENDED[machine.status] ?? text}
      </Line>
    );
  }
  return (
    <Line icon={PHASE_ICONS[phase]}>
      {phase === 'resume' && machine.status === 'running'
        ? 'The machine is awake again.'
        : MACHINE_TEXTS[machine.status]}
    </Line>
  );
}

/** Older lines of the same kind are history: only the last one can do something about the machine. */
function MachineNotice({ phase, machine }: { phase: MachinePhase; machine: MachineView }) {
  const { session, latestMachine } = useChat();
  const now = session.machine;
  const isOver = machine.status === 'paused' || machine.status === 'destroyed' || machine.status === 'failed';
  const isNow = now?.generation === machine.generation && now.status === machine.status;
  const line = <MachineLine phase={phase} machine={machine} />;
  if (!isOver || !isNow || latestMachine !== machine) return line;
  return (
    <div className="grid justify-items-center gap-2">
      {line}
      <WakeAction besideReason />
    </div>
  );
}

interface LineProps {
  icon: LucideIcon;
  /** What goes on, instead of the icon. */
  busy?: StatusGlyphState | null;
  tone?: string;
  children: React.ReactNode;
}

function Line({ icon: Icon, busy = null, tone = 'text-muted-foreground', children }: LineProps) {
  return (
    <p className={`flex items-start justify-center gap-2 text-xs ${tone}`}>
      {busy !== null ? (
        <StatusGlyph state={busy} />
      ) : (
        <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
      )}
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

/** The API says it in UTC and adds the words of the harness. Here the time is the reader's own. */
function limitText({ minutes, resetsAt }: LimitHit, error: string): string {
  const reset = resetsAt
    ? `It resets on ${formatDateTime(resetsAt)}.`
    : 'The harness did not say when it resets.';
  const [, ...said] = error.split('\n\n');
  return [`${limitName(minutes)}: used up. ${reset}`, ...said].join(' ');
}

function FailedTurn({ turnId, error, limit }: Omit<Extract<Notice, { type: 'turn_failed' }>, 'type'>) {
  const { retryableTurnId, canSend, repeatLastMessage } = useChat();
  const reason = describeEnd(error);
  const source = failedSource(error);
  return (
    <Alert
      variant="destructive"
      title={
        source
          ? 'A connection that this session needs does not work'
          : limit
            ? 'The limit of the plan is reached'
            : (reason?.label ?? 'This turn failed')
      }
      action={
        canSend &&
        retryableTurnId === turnId && (
          <Button size="sm" variant="outline" onClick={repeatLastMessage}>
            <RotateCw aria-hidden />
            Retry
          </Button>
        )
      }
    >
      <span className="wrap-anywhere">
        {source
          ? `“${source.name}”: ${sentence(source.why)} So the agent did not start.`
          : limit
            ? limitText(limit, error)
            : (reason?.explanation ?? error)}
      </span>
      {source && (
        <span className="mt-1 block">
          <NeededConnectionAction name={source.name} />
        </span>
      )}
    </Alert>
  );
}
