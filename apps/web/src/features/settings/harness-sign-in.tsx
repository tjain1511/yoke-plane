import {
  type HarnessAccountView,
  type HarnessKind,
  HarnessSignInAnswer,
  HarnessSignInProblem,
  type HarnessSignInStart,
  type HarnessSignInStep,
} from '@yoke/contracts';
import { Alert, Button, DialogFooter, Field, Input, RadioGroup, RadioGroupItem } from '@yoke/ui';
import { ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useAnswerHarnessSignIn, useCancelHarnessSignIn } from '../../api/queries.ts';
import { formatTime, sentence } from '../../lib/format.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';

/** Whose page the person signs in on, and what it shows at the end. */
const VENDORS: Partial<Record<HarnessKind, string>> = { antigravity: 'Google' };
export const vendorOf = (harness: HarnessKind): string => VENDORS[harness] ?? HARNESS_NAMES[harness];

type Plans = Extract<HarnessSignInStep, { step: 'choose_plan' }>;

export interface FinishSignInProps {
  org: string;
  harness: HarnessKind;
  started: HarnessSignInStart;
  onDone: (account: HarnessAccountView, email: string | null) => void;
  /** Back to where it was started. It ended, or ends now. */
  onBack: () => void;
}

/** After the start: the vendor's page, the code that it shows, and maybe a plan. */
export function FinishSignIn({ org, harness, started, onDone, onBack }: FinishSignInProps) {
  const vendor = vendorOf(harness);
  const answer = useAnswerHarnessSignIn(org, started.id);
  const cancel = useCancelHarnessSignIn(org);
  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState<string>();
  const [asked, setAsked] = useState<Plans>();
  const [plan, setPlan] = useState('0');
  /** Whether a program still waits for this person. */
  const open = useRef(true);

  // Closing the dialog in any way ends it. React runs effects twice in development, so not at once.
  const latest = useRef(cancel);
  useEffect(() => {
    latest.current = cancel;
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const { id } = started;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (!mounted.current && open.current) latest.current(id);
      });
    };
  }, [started]);

  const send = (input: HarnessSignInAnswer) => {
    void answer.run(input, {
      onSuccess: (step) => {
        if (step.step === 'choose_plan') {
          setAsked(step);
          return;
        }
        open.current = false;
        onDone(step.account, step.email);
      },
      onError: () => {
        // The api ended it, whatever went wrong.
        open.current = false;
      },
    });
  };
  const submit = () => {
    if (asked) {
      send({ plan: Number(plan) });
      return;
    }
    const input = HarnessSignInAnswer.safeParse({ code });
    if (!input.success) {
      setInvalid(
        code.trim() === '' ? 'Paste the code.' : 'This is not a code: it has spaces in it, or is too long.',
      );
      return;
    }
    setInvalid(undefined);
    setCode('');
    send(input.data);
  };

  if (answer.error !== null) {
    return (
      <div className="grid gap-5">
        <SignInFailed error={answer.error} vendor={vendor} />
        <DialogFooter>
          <Button onClick={onBack}>Start again</Button>
        </DialogFooter>
      </div>
    );
  }
  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {asked ? (
        <Field
          label="Plan"
          hint={asked.email === null ? undefined : `You signed in as ${asked.email}, who has several.`}
        >
          <RadioGroup value={plan} onValueChange={setPlan}>
            {asked.plans.map((name, index) => (
              <RadioGroupItem key={index} value={String(index)} label={name} />
            ))}
          </RadioGroup>
        </Field>
      ) : (
        <>
          <div className="grid justify-items-start gap-2">
            <p className="text-sm">
              Sign in on {vendor}’s own page, with the account that has your plan. Yoke Plane never sees your
              password.
            </p>
            <Button asChild>
              <a href={started.authorizationUrl} target="_blank" rel="noopener noreferrer">
                Open {vendor}’s sign-in
                <ExternalLink aria-hidden />
                <span className="sr-only">(in a new tab)</span>
              </a>
            </Button>
          </div>
          <Field
            label="Code"
            required
            error={invalid}
            hint={`${vendor} shows it at the end. The whole address of that page works too. Until ${formatTime(started.expiresAt)}.`}
          >
            <Input
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
              }}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono"
              disabled={answer.isPending}
            />
          </Field>
        </>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" loading={answer.isPending}>
          Connect
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What to do about each problem, besides what the message says. */
const ADVICE: Record<HarnessSignInProblem, (vendor: string) => string> = {
  unavailable: () => 'Nothing was stored. You can also paste a login instead.',
  code_refused: (vendor) => `A code works once, for a few minutes. ${vendor} gives a new one each time.`,
  refused: (vendor) => `${vendor} said this about the account you signed in with.`,
  expired: () => 'Nothing was stored.',
  wrong_account: () => 'The stored login was not changed.',
  failed: () => 'Nothing was stored.',
};

export function SignInFailed({ error, vendor }: { error: unknown; vendor: string }) {
  const details = hasCode(error, 'harness_sign_in_failed') ? error.details : {};
  const reason = HarnessSignInProblem.safeParse(details['reason']).data;
  return (
    <Alert variant="destructive" title="The account was not connected">
      <p>{sentence(errorMessage(error))}</p>
      {reason && <p>{ADVICE[reason](vendor)}</p>}
    </Alert>
  );
}
