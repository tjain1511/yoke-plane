import type { AgentAnswers, AgentQuestion, Approval } from '@yoke/contracts';
import { Button, Checkbox, cn, Countdown, Input, Label, RadioGroup, RadioGroupItem, toast } from '@yoke/ui';
import { MessageCircleQuestionMark } from 'lucide-react';
import { type ReactNode, type SubmitEvent, useId, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useChat } from './chat-context.ts';
import { approvalCardId } from './focus.ts';
import type { QuestionPart } from './timeline.ts';
import { useQuestionFocus } from './use-question-focus.ts';

interface Choice {
  /** Places among the options. */
  chosen: readonly string[];
  written: string;
}
const NOTHING: Choice = { chosen: [], written: '' };
const OWN = 'own';

const answerTo = ({ options }: AgentQuestion, { chosen, written }: Choice) => [
  ...options.flatMap(({ label }, index) => (chosen.includes(String(index)) ? label : [])),
  ...((chosen.includes(OWN) || options.length === 0) && written.trim() !== '' ? [written.trim()] : []),
];

interface FormProps {
  questions: readonly AgentQuestion[];
  onAnswer: (answers: AgentAnswers) => void;
  sending: boolean;
  /** Next to the button. */
  children?: ReactNode;
}

function QuestionForm({ questions, onAnswer, sending, children }: FormProps) {
  const [choices, setChoices] = useState<Readonly<Record<string, Choice>>>({});
  const answers = questions.map((question) => answerTo(question, choices[question.id] ?? NOTHING));
  const isReady = answers.every((given) => given.length > 0);
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!isReady || sending) return;
    onAnswer(Object.fromEntries(questions.map(({ id }, index) => [id, answers[index] ?? []])));
  };
  return (
    <form className="grid min-w-0 gap-4" onSubmit={submit}>
      {questions.map((question) => (
        <Question
          key={question.id}
          question={question}
          choice={choices[question.id] ?? NOTHING}
          onChange={(choice) => {
            setChoices({ ...choices, [question.id]: choice });
          }}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!isReady} loading={sending}>
          Answer
        </Button>
        {children}
      </div>
    </form>
  );
}

const optionLabel = (label: string) => <span className="font-normal wrap-anywhere">{label}</span>;

function Question({
  question,
  choice,
  onChange,
}: {
  question: AgentQuestion;
  choice: Choice;
  onChange: (choice: Choice) => void;
}) {
  const id = useId();
  const { options, multiple, header } = question;
  const own = (
    <Input
      aria-label={options.length === 0 ? question.question : 'Your own answer'}
      value={choice.written}
      maxLength={4_000}
      placeholder={options.length === 0 ? 'Your answer' : 'Something else'}
      onChange={({ target }) => {
        const others = multiple ? choice.chosen.filter((one) => one !== OWN) : [];
        // Who writes an answer wants it to count.
        onChange({ written: target.value, chosen: target.value === '' ? others : [...others, OWN] });
      }}
    />
  );
  return (
    <div role="group" aria-labelledby={id} className="grid min-w-0 gap-3">
      <p id={id} className="wrap-anywhere">
        {header !== null && header !== '' && (
          <span className="mr-2 rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {header}
          </span>
        )}
        <span className="font-medium">{question.question}</span>
        {multiple && <span className="text-muted-foreground"> Choose any.</span>}
      </p>
      {options.length > 0 &&
        (multiple ? (
          <div className="grid gap-3 pointer-coarse:gap-0">
            {options.map(({ label, description }, index) => (
              <MultipleOption
                key={label}
                label={label}
                description={description}
                checked={choice.chosen.includes(String(index))}
                onChange={(checked) => {
                  const others = choice.chosen.filter((one) => one !== String(index));
                  onChange({ ...choice, chosen: checked ? [...others, String(index)] : others });
                }}
              />
            ))}
          </div>
        ) : (
          <RadioGroup
            aria-labelledby={id}
            value={choice.chosen[0] ?? ''}
            onValueChange={(chosen) => {
              onChange({ written: '', chosen: [chosen] });
            }}
          >
            {options.map(({ label, description }, index) => (
              <RadioGroupItem
                key={label}
                value={String(index)}
                label={optionLabel(label)}
                description={description}
              />
            ))}
          </RadioGroup>
        ))}
      {own}
    </div>
  );
}

function MultipleOption({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string | null;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 pointer-coarse:gap-3 pointer-coarse:py-3.5">
      <Checkbox
        id={id}
        checked={checked}
        {...(description !== null && { 'aria-describedby': `${id}-description` })}
        onCheckedChange={(next) => {
          onChange(next === true);
        }}
      />
      <div className="grid gap-1 pt-px">
        <Label htmlFor={id} className="pointer-coarse:-my-3.5 pointer-coarse:py-3.5">
          {optionLabel(label)}
        </Label>
        {description !== null && (
          <p id={`${id}-description`} className="text-sm text-muted-foreground">
            {description}
          </p>
        )}
      </div>
    </div>
  );
}

interface CardProps {
  id: string;
  asker?: string | undefined;
  aside?: ReactNode;
  children: ReactNode;
}

function Card({ id, asker, aside, children }: CardProps) {
  const titleId = useId();
  const ref = useQuestionFocus();
  return (
    <div
      ref={ref}
      id={approvalCardId(id)}
      role="group"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="arrive grid min-w-0 scroll-my-6 gap-4 rounded-lg border border-info/40 bg-info/5 p-4 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p id={titleId} className="flex min-w-0 items-center gap-2 font-medium">
          <MessageCircleQuestionMark aria-hidden className="size-4 shrink-0 text-info" />
          {asker === undefined ? 'The agent asks you' : `The subagent ${asker} asks you`}
        </p>
        {aside}
      </div>
      {children}
    </div>
  );
}

const ONLY_OWNER = 'Only the owner of this session can answer.';

/** What was asked, and what came of it. */
function Asked({
  questions,
  answers,
  outcome,
}: {
  questions: readonly AgentQuestion[];
  answers?: AgentAnswers | undefined;
  outcome?: string | undefined;
}) {
  return (
    <dl className="arrive grid min-w-0 gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
      {questions.map(({ id, question }) => {
        const given = answers?.[id];
        return (
          <div key={id} className="grid min-w-0 gap-0.5 wrap-anywhere">
            <dt className="text-muted-foreground">{question}</dt>
            <dd className={cn(!given && 'text-muted-foreground')}>{given?.join(', ') ?? outcome}</dd>
          </div>
        );
      })}
    </dl>
  );
}

const OUTCOMES: Partial<Record<Approval['status'], string>> = {
  denied: 'No answer. The agent goes on without one.',
  expired: 'Nobody answered in time',
};

/** Questions that the agent waits for. */
export function AskedApproval({
  approval,
  questions,
  asker,
}: {
  approval: Approval;
  questions: readonly AgentQuestion[];
  asker?: string | undefined;
}) {
  const { access, answerApproval } = useChat();
  const [sending, setSending] = useState<'allow' | 'deny' | null>(null);
  if (approval.status !== 'pending') {
    return <Asked questions={questions} answers={approval.answers} outcome={OUTCOMES[approval.status]} />;
  }
  const send = (decision: 'allow' | 'deny', answers?: AgentAnswers) => {
    if (sending !== null) return;
    setSending(decision);
    answerApproval(approval.id, { decision, ...(answers && { answers }) }).catch((error: unknown) => {
      setSending(null);
      toast({
        variant: 'destructive',
        title: hasCode(error, 'approval_not_pending')
          ? 'This question was already answered or has expired'
          : 'Your answer was not sent',
        description: errorMessage(error),
      });
    });
  };
  return (
    <Card
      id={approval.id}
      asker={asker}
      aside={
        <Countdown
          label="Expires in"
          deadline={approval.expiresAt}
          warnBelowMs={60_000}
          className="text-xs [&>svg]:size-3.5"
        />
      }
    >
      {access === 'write' ? (
        <QuestionForm
          questions={questions}
          sending={sending === 'allow'}
          onAnswer={(answers) => {
            send('allow', answers);
          }}
        >
          <Button
            size="sm"
            variant="ghost"
            loading={sending === 'deny'}
            onClick={() => {
              send('deny');
            }}
          >
            Go on without an answer
          </Button>
        </QuestionForm>
      ) : (
        <>
          <Asked questions={questions} />
          <p className="text-muted-foreground">{ONLY_OWNER}</p>
        </>
      )}
    </Card>
  );
}

/** One answer stands for itself. Of several, each says what it is about. */
function asMessage(questions: readonly AgentQuestion[], answers: AgentAnswers): string {
  const given = questions.map(({ id, question }) => [question, (answers[id] ?? []).join(', ')] as const);
  return given.length === 1
    ? (given[0]?.[1] ?? '')
    : given.map(([question, answer]) => `${question}\n${answer}`).join('\n\n');
}

/** Questions that the agent does not wait for. The next message, whatever it says, is the answer. */
export function AskedQuestion({ part }: { part: QuestionPart }) {
  const { access, say, openQuestions } = useChat();
  const { key, questions } = part;
  if (!openQuestions.has(key)) return <Asked questions={questions} />;
  return (
    <Card id={key}>
      {access === 'write' && say ? (
        <QuestionForm
          questions={questions}
          sending={false}
          onAnswer={(answers) => {
            say(asMessage(questions, answers));
          }}
        >
          <span className="text-xs text-muted-foreground">It is sent as your next message.</span>
        </QuestionForm>
      ) : (
        <>
          <Asked questions={questions} />
          <p className="text-muted-foreground">
            {access === 'write' ? 'Answer it in the conversation.' : ONLY_OWNER}
          </p>
        </>
      )}
    </Card>
  );
}
