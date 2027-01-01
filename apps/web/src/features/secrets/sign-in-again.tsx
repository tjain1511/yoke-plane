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
import { createContext, type ReactNode, useContext, useEffect, useEffectEvent, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useSecretSource, useSignInToAwsAgain } from '../../api/secrets-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';
import { Code } from './aws-sign-in.tsx';

interface Connection {
  sourceId: string;
  name: string;
}

const SignInContext = createContext<((connection: Connection) => void) | null>(null);

/**
 * Has the dialog for all pages. What offers a sign-in goes away as soon as one is under way, so it cannot have
 * the dialog itself.
 */
export function SignInProvider({ children }: { children: ReactNode }) {
  const { slug } = useOrg();
  const [connection, setConnection] = useState<Connection | null>(null);
  const start = useSignInToAwsAgain(slug);
  return (
    <SignInContext
      value={(chosen) => {
        setConnection(chosen);
        start.mutate(chosen.sourceId);
      }}
    >
      {children}
      {connection && (
        <SignInDialog
          {...connection}
          start={start}
          onClose={() => {
            setConnection(null);
          }}
        />
      )}
    </SignInContext>
  );
}

/** Signs in to AWS again for a connection, without leaving the page. */
export function SignInAgain({
  sourceId,
  name,
  ...props
}: Connection & Omit<ButtonProps, 'onClick' | 'name'>) {
  const signIn = useContext(SignInContext);
  return (
    <Button
      size="sm"
      {...props}
      onClick={() => {
        signIn?.({ sourceId, name });
      }}
    >
      Sign in again
    </Button>
  );
}

function SignInDialog({
  sourceId,
  name,
  start,
  onClose,
}: Connection & {
  start: ReturnType<typeof useSignInToAwsAgain>;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const source = useSecretSource(slug, sourceId).data;
  // What was known before it began says nothing about this sign-in.
  const signIn = start.isSuccess ? source?.signIn : undefined;
  const done = signIn?.status === 'signed_in';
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
                    start.mutate(sourceId);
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
