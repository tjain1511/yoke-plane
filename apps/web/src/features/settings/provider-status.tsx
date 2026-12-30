import type { ProfileValidation, ProviderProfileDetail, ProviderProfileView } from '@yoke/contracts';
import { Alert, Badge, type BadgeProps, Button, cn, RelativeTime, Spinner } from '@yoke/ui';
import { Fragment, type ReactNode } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useValidateProviderProfile } from '../../api/queries.ts';
import { capabilityFacts, PROVIDER_NAMES } from '../providers/providers.ts';
import { useOrg } from '../shell/org-context.ts';

const VALIDATION: Record<ProfileValidation['state'], { label: string; variant: BadgeProps['variant'] }> = {
  draft: { label: 'Not validated', variant: 'outline' },
  valid: { label: 'Valid', variant: 'success' },
  invalid: { label: 'Validation failed', variant: 'destructive' },
};

export function ValidationBadge({ state }: Pick<ProfileValidation, 'state'>) {
  const { label, variant } = VALIDATION[state];
  return <Badge variant={variant}>{label}</Badge>;
}

export function EnabledBadge({ disabled }: Pick<ProviderProfileView, 'disabled'>) {
  return <Badge variant={disabled ? 'outline' : 'success'}>{disabled ? 'Disabled' : 'Enabled'}</Badge>;
}

export interface Fact {
  name: string;
  value: ReactNode;
}

/** `wide` puts two facts on a line where there is room. */
export function Facts({ label, facts, wide = false }: { label: string; facts: Fact[]; wide?: boolean }) {
  return (
    <dl
      aria-label={label}
      className={cn(
        'grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]',
        wide && 'lg:grid-cols-[auto_1fr_auto_1fr]',
      )}
    >
      {facts.map(({ name, value }) => (
        <Fragment key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="min-w-0 break-words max-sm:mb-1.5">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** Tells two keys apart without showing either. */
export function Fingerprint({ credential }: { credential: { fingerprint: string; version: number } | null }) {
  return credential ? (
    <>
      <code className="font-mono text-xs">{credential.fingerprint}</code>
      {credential.version > 1 && (
        <span className="text-muted-foreground"> (rotated {credential.version - 1}×)</span>
      )}
    </>
  ) : (
    <>None</>
  );
}

export const LastUsed = ({ at }: { at: string | null | undefined }) =>
  at ? <RelativeTime value={at} /> : <>Never</>;

/** In the provider's own words. */
export function Problems({ kind, problems }: Pick<ProviderProfileView, 'kind'> & { problems: string[] }) {
  return (
    <Alert variant="destructive" title={`${PROVIDER_NAMES[kind]} cannot be used like this`}>
      <ul className="list-disc pl-4">
        {problems.map((problem) => (
          <li key={problem} className="break-words">
            {problem}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

/** What the last check of a version found, and a way to check again. */
export function VersionCheck({
  profile,
  version,
  prominent = false,
}: {
  profile: ProviderProfileDetail;
  version: ProviderProfileDetail['versions'][number];
  prominent?: boolean;
}) {
  const { slug, access } = useOrg();
  const validate = useValidateProviderProfile(slug, profile.id);
  const { state, problems, checkedAt } = version.validation;
  const provider = PROVIDER_NAMES[profile.kind];
  const facts = capabilityFacts(version);
  return (
    <div className="grid gap-4">
      {validate.isPending ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner label={null} />
          Asking {provider}. This can take a moment.
        </p>
      ) : state === 'invalid' ? (
        <Problems kind={profile.kind} problems={problems} />
      ) : (
        facts.length > 0 && <Facts label={`What version ${String(version.version)} offers`} facts={facts} />
      )}
      {validate.isError && (
        <Alert variant="destructive" title="The check did not finish">
          {errorMessage(validate.error)}
        </Alert>
      )}
      {access.manageProviders && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant={prominent && state === 'draft' ? 'default' : 'outline'}
            size={prominent ? 'md' : 'sm'}
            loading={validate.isPending}
            aria-label={`${state === 'draft' ? 'Validate' : 'Validate again'}: version ${String(version.version)}`}
            onClick={() => {
              validate.mutate(version.version);
            }}
          >
            {state === 'draft' ? 'Validate' : 'Validate again'}
          </Button>
          {checkedAt && (
            <span className="text-xs text-muted-foreground">
              Checked <RelativeTime value={checkedAt} />
            </span>
          )}
        </div>
      )}
    </div>
  );
}
