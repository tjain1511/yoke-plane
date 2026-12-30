import type { SecretSourceView } from '@yoke/contracts';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle, CodeBlock } from '@yoke/ui';
import { type SetupStep, setupSteps } from './identity-steps.ts';

/** What an admin of the other side does once, so that no credential has to be stored here. */
export function IdentitySetup({ source }: { source: SecretSourceView }) {
  const steps = setupSteps(source);
  if (!source.identity || steps.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Let it in on the other side</CardTitle>
        <CardDescription>
          Do this once where the connection leads, then check it. Nothing here is a secret.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-5">
        {!source.identity.reachable && (
          <Alert variant="warning" title="This installation has no public https address">
            The other side fetches the public keys from {source.identity.issuer}, so it has to reach it.
          </Alert>
        )}
        <ol className="grid grid-cols-1 gap-5">
          {steps.map((step, index) => (
            <Step key={step.title} step={step} number={index + 1} />
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function Step({ step: { title, hint, code }, number }: { step: SetupStep; number: number }) {
  return (
    <li className="grid grid-cols-1 gap-2">
      <h3 className="text-sm font-medium">
        {number}. {title}
      </h3>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <CodeBlock title={title} code={code} wrap />
    </li>
  );
}
