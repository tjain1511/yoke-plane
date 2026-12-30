import { BrandWorking, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@yoke/ui';
import { LogIn, MessagesSquare, Server, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { currentPath, useServices } from '../../services.tsx';
import { FullPage } from '../shell/full-page.tsx';

const POINTS = [
  { icon: Server, text: 'Every session runs on its own machine, never shared with another.' },
  { icon: MessagesSquare, text: 'Conversations outlive the machines that worked on them.' },
  { icon: ShieldCheck, text: 'Agents ask before they use a tool you want to watch.' },
];

/** What anyone sees who is not signed in, at any address. Signing in comes back to that address. */
export function LandingPage() {
  useDocumentTitle('Sign in');
  const { signIn } = useServices();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    // The browser can bring this very page back when somebody returns from the sign-in.
    const back = ({ persisted }: PageTransitionEvent) => {
      if (persisted) setLeaving(false);
    };
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pageshow', back);
    };
  }, []);
  return (
    <FullPage>
      <Card className="w-full max-w-sm gap-6 py-7">
        <CardHeader className="px-7">
          <BrandWorking size="xl" className="mb-3" />
          <CardTitle as="h1" className="text-xl">
            Coding agents, each on its own machine
          </CardTitle>
          <CardDescription>Sign in with your work account to start or continue a session.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 px-7">
          <ul className="grid gap-3">
            {POINTS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex gap-3 text-sm text-muted-foreground">
                <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground" />
                {text}
              </li>
            ))}
          </ul>
          <Button
            size="lg"
            className="w-full"
            loading={leaving}
            onClick={() => {
              setLeaving(true);
              signIn(currentPath());
            }}
          >
            {!leaving && <LogIn aria-hidden />}
            Sign in
          </Button>
        </CardContent>
      </Card>
    </FullPage>
  );
}
