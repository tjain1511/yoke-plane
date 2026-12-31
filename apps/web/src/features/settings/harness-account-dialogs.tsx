import { zodResolver } from '@hookform/resolvers/zod';
import {
  CreateHarnessAccount,
  HarnessAccountMode,
  HarnessAccountScope,
  type HarnessAccountView,
  HarnessKind,
  type HarnessSignInStart,
  type HarnessView,
} from '@yoke/contracts';
import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import {
  useCreateHarnessAccount,
  useHarnesses,
  useRotateHarnessAccount,
  useStartHarnessSignIn,
} from '../../api/queries.ts';
import { AUTH_MODE_NAMES, HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { CredentialField } from './credential-field.tsx';
import { FinishSignIn, SignInFailed, vendorOf } from './harness-sign-in.tsx';

const CredentialText = z
  .string()
  .trim()
  .min(1, 'Paste the credential.')
  .refine(
    (text) => text === '' || CreateHarnessAccount.shape.credential.safeParse(text).success,
    'This is too long for a credential.',
  );

const AccountForm = z.object({
  harness: HarnessKind,
  scope: HarnessAccountScope,
  mode: HarnessAccountMode,
  label: z.string().trim().min(1, 'Enter a label.').max(120, 'The label can have at most 120 characters.'),
  credential: CredentialText,
});
type AccountForm = z.infer<typeof AccountForm>;

function AccountDialog({
  title,
  description,
  children,
  onClose,
  onCloseAutoFocus,
}: {
  title: string;
  description: string;
  children: ReactNode;
  onClose: () => void;
  onCloseAutoFocus?: NewAccountDialogProps['onCloseAutoFocus'];
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent {...(onCloseAutoFocus && { onCloseAutoFocus })}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export interface NewAccountDialogProps {
  /** Chosen from the start, when somebody came here for it. */
  harness: HarnessKind | undefined;
  onAdded?: (account: HarnessAccountView) => void;
  onClose: () => void;
  /** Where the focus goes afterwards, when that is not where it was before. */
  onCloseAutoFocus?: (event: Event) => void;
}

export function NewAccountDialog({ harness, onAdded, onClose, onCloseAutoFocus }: NewAccountDialogProps) {
  const { slug } = useOrg();
  const harnesses = useHarnesses(slug);
  return (
    <AccountDialog
      title="Add a harness account"
      description="A login that sessions can use. You can replace or remove it at any time."
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <Loaded query={harnesses} failure="The harnesses could not be loaded" headingAs="h3">
        {({ items }) => {
          const choices = items.filter(({ authModes }) => authModes.length > 0);
          const enabled = choices.filter((item) => item.enabled);
          const first = enabled.find(({ kind }) => kind === harness) ?? enabled[0];
          return first ? (
            <NewAccountForm harnesses={choices} first={first} onAdded={onAdded} onClose={onClose} />
          ) : (
            <Alert title="No harness here needs an account">
              Whoever runs this installation decides which harnesses are enabled.
            </Alert>
          );
        }}
      </Loaded>
    </AccountDialog>
  );
}

/** The modes an account can be stored with. */
const storable = ({ authModes }: HarnessView, scope: HarnessAccountScope): HarnessAccountMode[] =>
  authModes.flatMap(({ mode, enabled }) => {
    if (!enabled || mode === 'subscription_in_session') return [];
    return scope === 'organization' && mode === 'subscription_stored' ? [] : [mode];
  });

const MODE_HINTS: Record<HarnessAccountMode, string> = {
  api_key: 'Billed by use.',
  subscription_stored: 'Uses the plan you already pay for, within its limits.',
};

function NewAccountForm({
  harnesses,
  first,
  onAdded,
  onClose,
}: {
  harnesses: HarnessView[];
  first: HarnessView;
  onAdded: NewAccountDialogProps['onAdded'];
  onClose: () => void;
}) {
  const { slug, access } = useOrg();
  const create = useCreateHarnessAccount(slug);
  /** Signing in first, where there is that: it takes nothing but a click. */
  const modeFor = (harness: HarnessView, scope: HarnessAccountScope) => {
    const possible = storable(harness, scope);
    return harness.signIn && possible.includes('subscription_stored') ? 'subscription_stored' : possible[0];
  };
  const form = useForm<AccountForm>({
    mode: 'onChange',
    resolver: zodResolver(AccountForm),
    defaultValues: {
      harness: first.kind,
      scope: 'personal',
      mode: modeFor(first, 'personal') ?? 'api_key',
      label: '',
      credential: '',
    },
  });
  const { errors } = form.formState;
  const [kind, scope, mode] = useWatch({ control: form.control, name: ['harness', 'scope', 'mode'] });
  const harness = harnesses.find((item) => item.kind === kind) ?? first;
  const modes = storable(harness, scope);
  const start = useStartHarnessSignIn(slug);
  const [started, setStarted] = useState<HarnessSignInStart>();
  /** Chosen over signing in, by somebody who has the login already. */
  const [pasting, setPasting] = useState(false);
  const signsIn = harness.signIn && mode === 'subscription_stored' && !pasting;
  const refused = harness.authModes.filter(({ enabled, reason }) => !enabled && reason !== null);

  /** Keeps the mode when it is still possible and nothing is easier, and drops a credential that was meant for another. */
  const change = (next: { harness?: HarnessKind; scope?: HarnessAccountScope }) => {
    const chosen = harnesses.find((item) => item.kind === (next.harness ?? kind)) ?? harness;
    const possible = storable(chosen, next.scope ?? scope);
    const keep = possible.includes(mode) && !(next.harness && chosen.signIn);
    form.setValue('harness', chosen.kind);
    form.setValue('scope', next.scope ?? scope);
    if (!keep) form.setValue('mode', modeFor(chosen, next.scope ?? scope) ?? mode);
    if (next.harness || !keep) form.resetField('credential', { defaultValue: '' });
  };

  const added = (account: HarnessAccountView, email: string | null = null) => {
    const title = `${account.label} was added`;
    const description = `${email === null ? '' : `You signed in as ${email}. `}New sessions can use it.`;
    toast({ variant: 'success', title, description });
    onAdded?.(account);
    onClose();
  };
  const signIn = async () => {
    if (!(await form.trigger('label', { shouldFocus: true }))) return;
    const label = AccountForm.shape.label.parse(form.getValues('label'));
    await start.run(
      { harness: kind, label },
      {
        onSuccess: setStarted,
        onError: (error) => {
          if (hasCode(error, 'conflict')) form.setError('label', { message: errorMessage(error) });
        },
      },
    );
  };
  const store = form.handleSubmit((values) => {
    // Whatever comes of it, the credential does not stay in the page.
    form.resetField('credential', { defaultValue: '' });
    void create.run(values, {
      onSuccess: (account) => {
        added(account);
      },
      onError: (error) => {
        if (hasCode(error, 'conflict')) form.setError('label', { message: errorMessage(error) });
        if (hasCode(error, 'auth_mode_not_allowed')) form.setError('mode', { message: errorMessage(error) });
        for (const { path, message } of invalidFields(error)) {
          if (path in AccountForm.shape) form.setError(path as keyof AccountForm, { message });
        }
      },
    });
  });
  const explained = Object.keys(errors).length > 0;

  if (started) {
    return (
      <FinishSignIn
        org={slug}
        harness={kind}
        started={started}
        onDone={added}
        onBack={() => {
          setStarted(undefined);
        }}
      />
    );
  }
  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        if (signsIn) {
          event.preventDefault();
          void signIn();
        } else void store(event);
      }}
    >
      <Field label="Harness" required error={errors.harness?.message}>
        <Select
          value={kind}
          onValueChange={(value) => {
            change({ harness: value as HarnessKind });
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {harnesses.map((item) => (
              <SelectItem key={item.kind} value={item.kind} disabled={!item.enabled}>
                {HARNESS_NAMES[item.kind]}
                {!item.enabled && ' (not enabled on this installation)'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {access.manageHarnessAccounts && (
        <Field label="Who can use it">
          <RadioGroup
            value={scope}
            onValueChange={(value) => {
              change({ scope: value as HarnessAccountScope });
            }}
          >
            <RadioGroupItem value="personal" label="Only me" />
            <RadioGroupItem
              value="organization"
              label="Everyone in the organization"
              description="With an API key only: a subscription belongs to one person and cannot be shared."
            />
          </RadioGroup>
        </Field>
      )}

      {modes.length === 0 ? (
        <Alert variant="warning" title="No kind of account can be added here" />
      ) : (
        <>
          <Field label="Signs in with" error={errors.mode?.message}>
            <Controller
              control={form.control}
              name="mode"
              render={({ field }) => (
                <RadioGroup
                  value={field.value}
                  onValueChange={(value) => {
                    field.onChange(value);
                    form.resetField('credential', { defaultValue: '' });
                  }}
                >
                  {modes.map((option) => (
                    <RadioGroupItem
                      key={option}
                      value={option}
                      label={AUTH_MODE_NAMES[option]}
                      description={MODE_HINTS[option]}
                    />
                  ))}
                </RadioGroup>
              )}
            />
          </Field>
          <Refused modes={refused} />
          <Field
            label="Label"
            required
            hint="How you will recognize it when you start a session."
            error={errors.label?.message}
          >
            <Input {...form.register('label')} autoComplete="off" />
          </Field>
          {harness.signIn && mode === 'subscription_stored' && (
            <OtherWay
              harness={kind}
              pasting={pasting}
              onChange={(next) => {
                setPasting(next);
                form.resetField('credential', { defaultValue: '' });
              }}
            />
          )}
          {!signsIn && (
            <CredentialField
              // Another field for every harness and mode, so that nothing typed in one shows in the next.
              key={`${kind} ${mode}`}
              harness={kind}
              mode={mode}
              error={errors.credential?.message}
              field={form.register('credential')}
            />
          )}
        </>
      )}
      {signsIn && start.error !== null && !explained && (
        <SignInFailed error={start.error} vendor={vendorOf(kind)} />
      )}
      {create.error !== null && !explained && (
        <Alert variant="destructive" title="The account was not added">
          {errorMessage(create.error)}
        </Alert>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending || start.isPending} disabled={modes.length === 0}>
          {signsIn ? `Sign in with ${HARNESS_NAMES[kind]}` : 'Add account'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Signing in is the way; pasting a login file is for when it does not work. */
function OtherWay({
  harness,
  pasting,
  onChange,
}: {
  harness: HarnessKind;
  pasting: boolean;
  onChange: (pasting: boolean) => void;
}) {
  return (
    <div className="grid justify-items-start text-sm text-muted-foreground">
      {!pasting && <p>You sign in on {vendorOf(harness)}’s page and bring back the code that it shows.</p>}
      <Button
        variant="link"
        className="px-0"
        onClick={() => {
          onChange(!pasting);
        }}
      >
        {pasting ? `Sign in with ${HARNESS_NAMES[harness]} instead` : 'Paste a token file instead'}
      </Button>
    </div>
  );
}

function Refused({ modes }: { modes: HarnessView['authModes'] }) {
  if (modes.length === 0) return null;
  return (
    <ul aria-label="Not available" className="grid gap-1 text-xs text-muted-foreground">
      {modes.map(({ mode, reason }) => (
        <li key={mode}>
          {AUTH_MODE_NAMES[mode]} is not available: {reason}.
        </li>
      ))}
    </ul>
  );
}

const RotateForm = z.object({ credential: CredentialText });

export function RotateAccountDialog({
  account,
  onClose,
}: {
  account: HarnessAccountView;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const rotate = useRotateHarnessAccount(slug, account.id);
  const harnesses = useHarnesses(slug);
  const start = useStartHarnessSignIn(slug);
  const [started, setStarted] = useState<HarnessSignInStart>();
  const [pasting, setPasting] = useState(false);
  const canSignIn =
    account.mode === 'subscription_stored' &&
    harnesses.data?.items.some(({ kind, signIn }) => kind === account.harness && signIn) === true;
  const signsIn = canSignIn && !pasting;
  const form = useForm({
    mode: 'onChange',
    resolver: zodResolver(RotateForm),
    defaultValues: { credential: '' },
  });
  const problem = form.formState.errors.credential?.message;
  const submit = form.handleSubmit(({ credential }) => {
    form.resetField('credential', { defaultValue: '' });
    void rotate.run(credential, {
      onSuccess: ({ label }) => {
        toast({ variant: 'success', title: `${label} has a new credential` });
        onClose();
      },
      onError: (error) => {
        const [field] = invalidFields(error);
        if (field) form.setError('credential', { message: field.message });
      },
    });
  });
  const name = HARNESS_NAMES[account.harness];
  return (
    <AccountDialog
      title={`Rotate ${account.label}`}
      description="Replaces the stored credential. Sessions with this account use the new one from their next turn."
      onClose={onClose}
    >
      {started ? (
        <FinishSignIn
          org={slug}
          harness={account.harness}
          started={started}
          onDone={({ label }) => {
            toast({ variant: 'success', title: `${label} has a new login` });
            onClose();
          }}
          onBack={() => {
            setStarted(undefined);
          }}
        />
      ) : (
        <form
          noValidate
          className="grid gap-5"
          onSubmit={(event) => {
            if (signsIn) {
              event.preventDefault();
              void start.run({ accountId: account.id }, { onSuccess: setStarted });
            } else void submit(event);
          }}
        >
          {canSignIn && <OtherWay harness={account.harness} pasting={pasting} onChange={setPasting} />}
          {signsIn && start.error !== null && (
            <SignInFailed error={start.error} vendor={vendorOf(account.harness)} />
          )}
          {!signsIn && (
            <CredentialField
              harness={account.harness}
              mode={account.mode}
              error={problem}
              field={form.register('credential')}
            />
          )}
          {rotate.error !== null && !problem && (
            <Alert variant="destructive" title="The credential was not replaced">
              {errorMessage(rotate.error)}
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={rotate.isPending || start.isPending}>
              {signsIn ? `Sign in with ${name}` : 'Rotate'}
            </Button>
          </DialogFooter>
        </form>
      )}
    </AccountDialog>
  );
}
