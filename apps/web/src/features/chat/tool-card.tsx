import { Link } from '@tanstack/react-router';
import type { AnswerApproval, Approval } from '@yoke/contracts';
import {
  Button,
  CodeBlock,
  CollapsibleCard,
  Countdown,
  JsonView,
  StatusGlyph,
  StatusText,
  toast,
} from '@yoke/ui';
import { Ban, Check, CircleSlash, type LucideIcon, ShieldQuestion, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { describeDenial } from '../../lib/connector-denials.ts';
import { type ToolLabel, toolLabel } from '../connectors/connectors.ts';
import { toolOwner } from '../harnesses/harnesses.ts';
import { useOrg } from '../shell/org-context.ts';
import { useChat } from './chat-context.ts';
import { approvalCardId, focusNextApproval } from './focus.ts';
import type { DeniedPart, ToolPart } from './timeline.ts';

const TOOL_STATES: Record<ToolPart['status'], { label: string; icon: LucideIcon | null; tone: string }> = {
  running: { label: 'Running', icon: null, tone: 'text-info' },
  ok: { label: 'Done', icon: Check, tone: 'text-success' },
  failed: { label: 'Failed', icon: X, tone: 'text-destructive' },
  stopped: { label: 'Stopped', icon: CircleSlash, tone: 'text-muted-foreground' },
};

const APPROVAL_LABELS: Record<Approval['status'], string> = {
  pending: 'Waiting for approval',
  allowed: 'Allowed',
  denied: 'Denied',
  expired: 'Approval expired',
};

/** A tool of a connector has the names that people use, whoever reports the call. */
export function ToolName(call: ToolLabel) {
  const { connectors } = useChat();
  const { connector, tool } = toolLabel(call, connectors);
  return (
    <span className="min-w-0 truncate font-mono text-xs">
      <span className="text-muted-foreground">{connector}</span>
      {tool !== null && (
        <>
          <span className="text-muted-foreground"> / </span>
          {tool}
        </>
      )}
    </span>
  );
}

const WAITING = { label: APPROVAL_LABELS.pending, icon: ShieldQuestion, tone: 'text-warning' };

/** `nested`: in the card of a subagent, which shows the question itself where it cannot be closed. */
export function ToolCard({ part, nested = false }: { part: ToolPart; nested?: boolean }) {
  const { status } = part;
  const asks = part.approval?.status === 'pending';
  if (asks && !nested && part.approval) return <ApprovalCard approval={part.approval} />;
  const approval = asks ? null : part.approval;
  const { label, icon: Icon, tone } = asks ? WAITING : TOOL_STATES[status];
  return (
    <CollapsibleCard
      className="arrive"
      summary={
        <>
          <ToolName connector={part.connector} tool={part.tool} />
          <span
            // A new element for each state, so that the change can be seen.
            key={label}
            className={`arrive ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs ${tone}`}
          >
            {approval && (
              <span className="text-muted-foreground max-sm:hidden">
                {APPROVAL_LABELS[approval.status]} ·
              </span>
            )}
            {Icon ? (
              <>
                <Icon aria-hidden className="size-3.5" />
                {label}
              </>
            ) : (
              <>
                <StatusGlyph state="tool" />
                <StatusText>{label}</StatusText>
              </>
            )}
          </span>
        </>
      }
    >
      <div className="grid gap-3">
        <JsonView title="Arguments" value={part.arguments} className="max-h-64" />
        {part.output !== null && <CodeBlock title="Result" code={part.output} wrap className="max-h-64" />}
        {part.error !== null && (
          <p className="wrap-anywhere text-destructive">
            <span className="font-medium">Error: </span>
            {part.error}
          </p>
        )}
        {status === 'stopped' && (
          <p className="text-muted-foreground">The turn ended before this call finished.</p>
        )}
      </div>
    </CollapsibleCard>
  );
}

const WHO_CAN_ANSWER: Record<Exclude<SessionAccess, 'write'>, string> = {
  viewer: 'Only the owner of this session can answer. Viewers cannot approve anything.',
  not_owner: 'Only the owner of this session can answer.',
};

/** Whether moving the focus would take it away from something the person is doing. */
function isIdle(element: Element | null) {
  return (
    element === null ||
    element === document.body ||
    (element instanceof HTMLTextAreaElement && element.value === '')
  );
}

interface ApprovalCardProps {
  approval: Approval;
  /** The subagent that asks. Missing: the agent itself. */
  asker?: string;
}

export function ApprovalCard({ approval, asker }: ApprovalCardProps) {
  if (approval.status === 'pending') return <PendingApproval approval={approval} asker={asker} />;
  return (
    <div className="arrive flex min-h-10 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
      <ToolName connector={approval.connector} tool={approval.tool} />
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
        {APPROVAL_LABELS[approval.status]}
      </span>
    </div>
  );
}

const ANSWERS = {
  allow: { decision: 'allow' },
  session: { decision: 'allow', remember: 'session' },
  always: { decision: 'allow', remember: 'always' },
  deny: { decision: 'deny' },
} as const satisfies Record<string, AnswerApproval>;

/** A question from the agent. Tool names and arguments are its text, so they are shown as data. */
function PendingApproval({ approval, asker }: { approval: Approval; asker: string | undefined }) {
  const { access, answerApproval, connectors } = useChat();
  const titleId = useId();
  const harness = toolOwner(approval.connector);
  const { connector, tool } = toolLabel(approval, connectors);
  const card = useRef<HTMLDivElement>(null);
  const [answer, setAnswer] = useState<keyof typeof ANSWERS | null>(null);
  const canAnswer = access === 'write';

  useEffect(() => {
    if (canAnswer && isIdle(document.activeElement)) card.current?.focus({ preventScroll: true });
  }, [canAnswer]);

  // A layout effect is cleaned up while the card is still in the page, so it can tell who had the focus.
  useLayoutEffect(() => {
    const element = card.current;
    return () => {
      if (element?.contains(document.activeElement)) queueMicrotask(focusNextApproval);
    };
  }, []);

  const send = (choice: keyof typeof ANSWERS) => {
    if (answer !== null) return;
    setAnswer(choice);
    answerApproval(approval.id, ANSWERS[choice]).catch((error: unknown) => {
      setAnswer(null);
      toast({
        variant: 'destructive',
        title: hasCode(error, 'approval_not_pending')
          ? 'This request was already answered or has expired'
          : 'Your answer was not sent',
        description: errorMessage(error),
      });
    });
  };

  return (
    <div
      ref={card}
      id={approvalCardId(approval.id)}
      role="group"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="arrive grid min-w-0 scroll-my-6 gap-3 rounded-lg border border-warning/40 bg-warning/5 p-4 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p id={titleId} className="flex min-w-0 items-center gap-2 font-medium">
          <ShieldQuestion aria-hidden className="size-4 shrink-0 text-warning" />
          <span className="wrap-anywhere">
            {harness === null ? (
              <>
                Allow <span className="font-mono">{tool}</span> on{' '}
                <span className="font-mono">{connector}</span>?
              </>
            ) : (
              <>
                Allow {harness} to use <span className="font-mono">{approval.tool}</span>?
              </>
            )}
          </span>
        </p>
        <Countdown
          label="Expires in"
          deadline={approval.expiresAt}
          warnBelowMs={60_000}
          className="text-xs [&>svg]:size-3.5"
        />
      </div>
      {asker !== undefined && (
        <p className="-mt-2 wrap-anywhere text-muted-foreground">
          Asked by the subagent <span className="font-medium text-foreground">{asker}</span>
        </p>
      )}
      <JsonView title="Arguments" value={approval.arguments} openDepth={2} className="max-h-64 bg-card" />
      {access === 'write' ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            loading={answer === 'allow'}
            disabled={answer !== null && answer !== 'allow'}
            onClick={() => {
              send('allow');
            }}
          >
            {answer !== 'allow' && <Check aria-hidden />}
            Allow
          </Button>
          {approval.rememberable &&
            (['session', 'always'] as const).map((choice) => (
              <Button
                key={choice}
                size="sm"
                variant="outline"
                loading={answer === choice}
                disabled={answer !== null && answer !== choice}
                onClick={() => {
                  send(choice);
                }}
              >
                {choice === 'session' ? 'Allow this tool for this session' : 'Always allow this tool'}
              </Button>
            ))}
          <Button
            size="sm"
            variant="outline"
            loading={answer === 'deny'}
            disabled={answer !== null && answer !== 'deny'}
            onClick={() => {
              send('deny');
            }}
          >
            {answer !== 'deny' && <X aria-hidden />}
            Deny
          </Button>
          <span className="text-xs text-muted-foreground">Only you can answer: this is your session.</span>
        </div>
      ) : (
        <p className="text-muted-foreground">{WHO_CAN_ANSWER[access]}</p>
      )}
    </div>
  );
}

export function DeniedNote({
  connector,
  tool,
  reason,
  code,
}: Pick<DeniedPart, 'connector' | 'tool' | 'reason' | 'code'>) {
  const { slug } = useOrg();
  const { access, connectors, connectorIds } = useChat();
  // The sign-in of the owner counts, so nobody else is sent there.
  const connectorId =
    code === 'sign_in_required' && access === 'write' ? connectorIds.get(connector) : undefined;
  return (
    <p className="arrive flex items-start gap-2 text-sm text-muted-foreground">
      <Ban aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        Blocked: <ToolName connector={connector} tool={tool} />. {describeDenial({ code, reason })}
        {connectorId !== undefined && (
          <>
            {' '}
            <Link
              to="/o/$orgSlug/settings/connectors/$connectorId"
              params={{ orgSlug: slug, connectorId }}
              className="rounded-sm text-foreground underline underline-offset-4"
            >
              Open {connectors.get(connector) ?? connector}
            </Link>
          </>
        )}
      </span>
    </p>
  );
}
