import {
  Alert,
  Button,
  type ButtonProps,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  LoadingLine,
  toast,
} from '@yoke/ui';
import { useEffect, useEffectEvent, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useSecretSource, useStartAwsSignIn } from '../../api/secrets-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';
import { Code } from './aws-sign-in.tsx';

interface SignInAgainProps extends Omit<ButtonProps, 'onClick'> {
  sourceId: string;
  /** Of the connection. */
  name: string;
}

/** Signs in to AWS again for a connection, without leaving the page. */
export function SignInAgain({ sourceId, name, ...props }: SignInAgainProps) {
  const { slug } = useOrg();
  const [open, setOpen] = useState(false);
  const start = useStartAwsSignIn(slug, sourceId);
  return (
    <>
      <Button
        size="sm"
        {...props}
        onClick={() => {
          setOpen(true);
          start.mutate();
        }}
      >
        Sign in again
      </Button>
      {open && (
        <SignInDialog
          sourceId={sourceId}
          name={name}
          start={start}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function SignInDialog({
  sourceId,
  name,
  start,
  onClose,
}: Pick<SignInAgainProps, 'sourceId' | 'name'> & {
  start: ReturnType<typeof useStartAwsSignIn>;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const source = useSecretSource(slug, sourceId).data;
  // What was known before it began says nothing about this sign-in.
  const signIn = start.isSuccess ? source?.signIn : undefined;
  const done = signIn?.status === 'signed_in';
  // What offered the sign-in goes away with its reason, and this dialog with it.
  const finish = useEffectEvent(() => {
    toast({
      variant: 'success',
      title: 'You are signed in to AWS',
      description: `Sessions have ${name} again from their next turn on.`,
    });
    onClose();
  });
  useEffect(() => {
    if (done) finish();
  }, [done]);
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sign in to AWS again</DialogTitle>
          <DialogDescription>For the connection {name}. Your password stays at AWS.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-4">
          {start.isError ? (
            <>
              <Alert variant="destructive" title="The sign-in did not start">
                {sentence(errorMessage(start.error))}
              </Alert>
              <div>
                <Button
                  size="sm"
                  onClick={() => {
                    start.mutate();
                  }}
                >
                  Try again
                </Button>
              </div>
            </>
          ) : source && signIn?.status === 'pending' && signIn.userCode !== null && signIn.verificationUri ? (
            <Code
              source={source}
              signIn={signIn}
              userCode={signIn.userCode}
              verificationUri={signIn.verificationUri}
              onCancelled={onClose}
            />
          ) : signIn && !done ? (
            <Alert variant="warning" title="The sign-in did not finish">
              {signIn.problem === null ? 'Start it again.' : sentence(signIn.problem)}
            </Alert>
          ) : (
            <LoadingLine>Asking AWS for a code.</LoadingLine>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
