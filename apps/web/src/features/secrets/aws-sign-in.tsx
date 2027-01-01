import type { AwsSignInView, SecretSourceConfig, SecretSourceView } from '@yoke/contracts';
import {
  Alert,
  Button,
  Field,
  LoadingLine,
  Panel,
  RelativeTime,
  Section,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@yoke/ui';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import {
  useAwsAccounts,
  useAwsRoles,
  useAwsSignInPoll,
  useConfigureSecretSource,
  useEndAwsSignIn,
  useStartAwsSignIn,
} from '../../api/secrets-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useNow } from '../../lib/use-now.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { signInEnd } from './secrets.ts';

type AwsSsoConfig = Extract<SecretSourceConfig, { kind: 'aws_sso' }>;

/** Who signed in to AWS for a connection, and what sessions get of their rights. */
export function AwsSignIn({ source, config }: { source: SecretSourceView; config: AwsSsoConfig }) {
  const { signIn } = source;
  return (
    <Section
      title="Sign-in to AWS"
      description={
        source.scope === 'personal'
          ? 'Your sessions act as you in AWS, with the rights of the permission set that you choose here.'
          : 'Sessions act in AWS as the person who signs in here, with the rights of the permission set that they choose. Everybody who may use the connection gets those rights.'
      }
    >
      <Panel>
        {signIn?.status === 'pending' ? (
          <Pending source={source} signIn={signIn} />
        ) : signIn?.status === 'signed_in' ? (
          <SignedIn source={source} config={config} signIn={signIn} />
        ) : (
          <SignedOut source={source} />
        )}
      </Panel>
    </Section>
  );
}

function StartButton({
  source,
  label,
  again = false,
}: {
  source: SecretSourceView;
  label: string;
  again?: boolean;
}) {
  const { slug } = useOrg();
  const start = useStartAwsSignIn(slug, source.id);
  return (
    <>
      {start.isError && (
        <Alert variant="destructive" title="The sign-in did not start">
          {sentence(errorMessage(start.error))}
        </Alert>
      )}
      <div>
        <Button
          size="sm"
          variant={again ? 'outline' : 'default'}
          loading={start.isPending}
          onClick={() => {
            start.mutate();
          }}
        >
          {label}
        </Button>
      </div>
    </>
  );
}

function SignedOut({ source }: { source: SecretSourceView }) {
  const problem = source.signIn?.problem;
  return (
    <>
      {problem != null ? (
        <Alert variant="warning" title="Nobody is signed in any more">
          {sentence(problem)}{' '}
          {source.required
            ? 'Turns do not start until somebody signs in again.'
            : 'Turns start without this connection until somebody signs in again.'}
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">
          Nobody has signed in yet. You get a code to confirm on a page of AWS. Your password stays there.
        </p>
      )}
      <StartButton source={source} label="Sign in to AWS" />
    </>
  );
}

function Pending({ source, signIn }: { source: SecretSourceView; signIn: AwsSignInView }) {
  if (signIn.userCode === null || signIn.verificationUri === null) {
    return (
      <>
        <p className="text-sm text-muted-foreground">
          {signIn.user?.displayName ?? 'Somebody'} is signing in. Only they see the code.
        </p>
        <StartButton source={source} label="Sign in instead" again />
      </>
    );
  }
  return (
    <Code
      source={source}
      signIn={signIn}
      userCode={signIn.userCode}
      verificationUri={signIn.verificationUri}
    />
  );
}

export function Code({
  source,
  signIn,
  userCode,
  verificationUri,
  onCancelled,
}: {
  source: SecretSourceView;
  signIn: AwsSignInView;
  userCode: string;
  verificationUri: string;
  onCancelled?: () => void;
}) {
  const { slug } = useOrg();
  const end = useEndAwsSignIn(slug, source.id);
  const poll = useAwsSignInPoll(slug, source.id, signIn);
  return (
    <>
      <p className="text-sm">Open AWS, sign in there, and allow the request only if it shows this code.</p>
      <p className="font-mono text-2xl font-semibold tracking-widest">
        <span className="sr-only">Code: </span>
        {userCode}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button asChild size="sm">
          <a href={verificationUri} target="_blank" rel="noopener noreferrer">
            Open AWS
            <ExternalLink aria-hidden />
          </a>
        </Button>
        <Button
          size="sm"
          variant="outline"
          loading={end.isPending}
          onClick={() => {
            end.mutate(undefined, { onSuccess: () => onCancelled?.() });
          }}
        >
          Cancel
        </Button>
      </div>
      {poll.isError ? (
        <Alert variant="warning" title="It is not known whether you are done">
          {sentence(errorMessage(poll.error))} This page keeps asking.
        </Alert>
      ) : (
        <LoadingLine>Waiting until you confirmed it. This page notices by itself.</LoadingLine>
      )}
    </>
  );
}

function SignedIn({
  source,
  config,
  signIn,
}: {
  source: SecretSourceView;
  config: AwsSsoConfig;
  signIn: AwsSignInView;
}) {
  const { slug, me } = useOrg();
  const now = useNow();
  const end = signInEnd(signIn, now);
  const signOut = useEndAwsSignIn(slug, source.id);
  const [ending, setEnding] = useState(false);
  const own = signIn.user?.id === me.user.id;
  const close = () => {
    signOut.reset();
    setEnding(false);
  };
  return (
    <>
      <p className="text-sm">
        {own ? 'You' : (signIn.user?.displayName ?? 'Somebody who left')} signed in
        {signIn.signedInAt !== null && (
          <>
            {' '}
            <RelativeTime value={signIn.signedInAt} />
          </>
        )}
        .{' '}
        {end === null
          ? 'It is renewed by itself for as long as the session in the access portal lasts.'
          : `${sentence(end.text)} AWS does not renew it.`}
      </p>
      {own ? (
        <ChooseAccount source={source} config={config} signIn={signIn} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Only they can choose another account or permission set. If you sign in yourself, yours are used
          instead.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEnding(true);
          }}
        >
          Sign out of AWS
        </Button>
        {!own && <StartButton source={source} label="Sign in instead" again />}
      </div>
      {ending && (
        <ConfirmDialog
          title="Sign out of AWS?"
          action="Sign out"
          isPending={signOut.isPending}
          error={signOut.error}
          onClose={close}
          onConfirm={() => {
            signOut.mutate(undefined, { onSuccess: close });
          }}
        >
          {source.required
            ? 'Turns do not start until somebody signs in again.'
            : 'Turns start without this connection until somebody signs in again.'}{' '}
          Keys that sessions have already work until they end.
        </ConfirmDialog>
      )}
    </>
  );
}

function ChooseAccount({
  source,
  config,
  signIn,
}: {
  source: SecretSourceView;
  config: AwsSsoConfig;
  signIn: AwsSignInView;
}) {
  const { slug } = useOrg();
  const accounts = useAwsAccounts(slug, source.id, signIn.signedInAt);
  const [accountId, setAccountId] = useState(config.accountId ?? '');
  const [roleName, setRoleName] = useState(config.roleName ?? '');
  const roles = useAwsRoles(slug, source.id, signIn.signedInAt, accountId);
  const configure = useConfigureSecretSource(slug, source.id);
  const changed = accountId !== config.accountId || roleName !== config.roleName;
  return (
    <Loaded query={accounts} failure="Your accounts could not be loaded" headingAs="h3">
      {({ items }) =>
        items.length === 0 ? (
          <Alert variant="warning" title="No account is assigned to you">
            An administrator of the Identity Center assigns accounts and permission sets to people.
          </Alert>
        ) : (
          <form
            className="grid grid-cols-1 gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!changed || roleName === '' || configure.isPending) return;
              const accountName = items.find(({ id }) => id === accountId)?.name;
              const chosen = { accountId, roleName, ...(accountName !== undefined && { accountName }) };
              void configure.run(
                { config: { ...config, ...chosen } },
                {
                  onSuccess: () => {
                    toast({ variant: 'success', title: `Sessions get ${roleName} from their next turn on` });
                  },
                },
              );
            }}
          >
            <Field label="Account">
              <Select
                value={accountId}
                onValueChange={(id) => {
                  setAccountId(id);
                  setRoleName('');
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {items.map(({ id, name }) => (
                    <SelectItem key={id} value={id}>
                      {name} ({id})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label="Permission set"
              hint="Choose one that can do no more than agents need. AWS says there how long its keys work: that has to be within the limit of this organization."
              error={roles.isError ? sentence(errorMessage(roles.error)) : undefined}
            >
              <Select
                // The choice of another account starts anew.
                key={accountId}
                value={roleName}
                disabled={!roles.data}
                onValueChange={setRoleName}
              >
                <SelectTrigger>
                  <SelectValue placeholder={accountId === '' ? 'Choose an account first' : 'Choose one'} />
                </SelectTrigger>
                <SelectContent>
                  {(roles.data?.items ?? []).map(({ name }) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {configure.error !== null && (
              <Alert variant="destructive" title="The choice was not stored">
                {sentence(errorMessage(configure.error))}
              </Alert>
            )}
            <div>
              <Button
                type="submit"
                size="sm"
                disabled={!changed || roleName === ''}
                loading={configure.isPending}
              >
                Use this permission set
              </Button>
            </div>
          </form>
        )
      }
    </Loaded>
  );
}
