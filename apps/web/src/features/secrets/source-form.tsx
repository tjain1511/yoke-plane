import { type PutSecretSourceConfiguration, SecretSourceKind } from '@yoke/contracts';
import {
  Alert,
  Button,
  Checkbox,
  Field,
  FormSection,
  Input,
  RadioGroup,
  RadioGroupItem,
  SaveBar,
  SecretInput,
  SecretTextarea,
  Textarea,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';
import { useFocusProblem } from '../automation/use-focus-problem.ts';
import { SOURCE_DESCRIPTIONS, SOURCE_NAMES } from './secrets.ts';
import {
  checkSource,
  credentialFields,
  type CredentialValues,
  fieldOf,
  NO_CREDENTIAL,
  type SourceField,
  type SourceProblems,
  type SourceValues,
} from './source-values.ts';

export interface SourceFormProps {
  initial: SourceValues;
  /** The kind stays as it is once there is a source. */
  exists: boolean;
  /** Those to choose from. */
  kinds?: readonly SecretSourceKind[];
  /** Fields above these ones, which the caller checks in `accept`. */
  children?: ReactNode;
  submitLabel: string;
  failure: string;
  /** Of the last attempt. */
  error: unknown;
  /** The error is shown at a field of the caller. */
  explained?: boolean;
  isPending: boolean;
  leave: ReactNode;
  onSubmit: (input: PutSecretSourceConfiguration) => void;
  /** Checks the fields of the caller. False stops the attempt. */
  accept?: () => boolean;
}

/** The settings of a source and its credential. The credential is dropped as soon as it was sent. */
export function SourceForm({
  initial,
  exists,
  kinds = SecretSourceKind.options,
  children,
  submitLabel,
  failure,
  error,
  explained = false,
  isPending,
  leave,
  onSubmit,
  accept = () => true,
}: SourceFormProps) {
  const [entered, setValues] = useState(initial);
  // Who can use it is chosen above, and decides which kinds there are.
  const values = kinds.includes(entered.kind) ? entered : { ...entered, kind: kinds[0] ?? entered.kind };
  const [credential, setCredential] = useState(NO_CREDENTIAL);
  const [found, setFound] = useState<SourceProblems>({});
  const [attempt, setAttempt] = useState<unknown>(null);
  const form = useFocusProblem(attempt ?? error);

  const refused: SourceProblems = {};
  for (const { path, message } of invalidFields(error)) {
    const field = fieldOf(path);
    if (field) refused[field] ??= sentence(message);
  }
  const problems = { ...refused, ...found };
  const shown = explained || Object.keys(refused).length > 0;

  const change = (next: Partial<SourceValues>) => {
    setValues((current) => ({ ...current, ...next }));
    setFound({});
  };
  const submit = () => {
    const accepted = accept();
    const checked = checkSource(values, credential);
    setFound(checked.ok ? {} : checked.problems);
    setAttempt(checked.ok && accepted ? null : {});
    if (!checked.ok || !accepted) return;
    // Whatever comes of it, the credential does not stay in the page.
    setCredential(NO_CREDENTIAL);
    onSubmit(checked.input);
  };

  const text = (field: Exclude<SourceField, keyof CredentialValues | 'sessionTags'>) => ({
    value: values[field],
    autoComplete: 'off',
    spellCheck: false,
    onChange: (event: { target: { value: string } }) => {
      change({ [field]: event.target.value });
    },
  });
  return (
    <form
      ref={form}
      noValidate
      className="grid grid-cols-1 gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isPending) submit();
      }}
    >
      <FormSection>
        {children}
        {!exists && (
          <Field label="Kind">
            <RadioGroup
              value={values.kind}
              onValueChange={(kind) => {
                setCredential(NO_CREDENTIAL);
                change({ kind: kind as SourceValues['kind'] });
              }}
            >
              {kinds.map((kind) => (
                <RadioGroupItem
                  key={kind}
                  value={kind}
                  label={SOURCE_NAMES[kind]}
                  description={SOURCE_DESCRIPTIONS[kind]}
                />
              ))}
            </RadioGroup>
          </Field>
        )}
        {values.kind === 'vault' && (
          <>
            <Field
              label="Address"
              required
              hint="For example https://vault.example.com."
              error={problems.address}
            >
              <Input type="url" {...text('address')} />
            </Field>
            <Field label="Namespace" hint="Only for Vault Enterprise and HCP." error={problems.namespace}>
              <Input {...text('namespace')} />
            </Field>
            <Field
              label="CA certificate"
              hint="In PEM, for a Vault whose certificate no public authority signed. Then only this one counts."
              error={problems.caCertificate}
            >
              <Textarea rows={3} className="font-mono text-xs" {...text('caCertificate')} />
            </Field>
            <Field label="What to read">
              <RadioGroup
                value={values.engine}
                onValueChange={(engine) => {
                  change({ engine: engine as SourceValues['engine'] });
                }}
              >
                <RadioGroupItem
                  value="kv2"
                  label="A stored secret (KV version 2)"
                  description="Sessions get its newest version."
                />
                <RadioGroupItem
                  value="dynamic"
                  label="New credentials"
                  description="Vault makes them for each session, for example for a database."
                />
                <RadioGroupItem
                  value="none"
                  label="Nothing"
                  description="Sessions only get a token, and ask Vault themselves."
                />
              </RadioGroup>
            </Field>
            {values.engine === 'kv2' && (
              <Field label="Mount" hint="Where the KV engine is mounted." error={problems.mount}>
                <Input {...text('mount')} />
              </Field>
            )}
            {values.engine !== 'none' && (
              <Field
                label="Path"
                required
                hint={
                  values.engine === 'kv2'
                    ? 'Below the mount, for example team/app.'
                    : 'The whole path, for example database/creds/app.'
                }
                error={problems.path}
              >
                <Input {...text('path')} />
              </Field>
            )}
            <Field label="How to sign in to Vault">
              <RadioGroup
                value={values.auth}
                onValueChange={(auth) => {
                  setCredential(NO_CREDENTIAL);
                  change({
                    auth: auth as SourceValues['auth'],
                    // Both are where Vault mounts them when nobody says so.
                    ...(['approle', 'jwt'].includes(values.authMount) && {
                      authMount: auth === 'jwt' ? 'jwt' : 'approle',
                    }),
                  });
                }}
              >
                <RadioGroupItem
                  value="jwt"
                  label="Trust this installation"
                  description="Vault checks who signed in, so no credential is stored. You get the commands to set it up next."
                />
                <RadioGroupItem
                  value="approle"
                  label="AppRole"
                  description="Signs in anew for each session."
                />
                <RadioGroupItem
                  value="token"
                  label="Token"
                  description="Used as it is. Nobody renews it, so it stops working when it runs out."
                />
              </RadioGroup>
            </Field>
            {values.auth === 'jwt' && (
              <Field label="Role in Vault" required hint="For example yoke." error={problems.role}>
                <Input {...text('role')} />
              </Field>
            )}
            {values.auth !== 'token' && (
              <Field label={values.auth === 'jwt' ? 'JWT mount' : 'AppRole mount'} error={problems.authMount}>
                <Input {...text('authMount')} />
              </Field>
            )}
            <Field
              label="Policies of session tokens"
              hint="Names with commas between them, to narrow a token that a session gets. Empty for those of the login."
              error={problems.tokenPolicies}
            >
              <Input {...text('tokenPolicies')} />
            </Field>
            <Field
              label="Minutes that a session token works"
              hint="It is revoked when the turn ends, and after this at the latest."
              error={problems.tokenMinutes}
            >
              <Input inputMode="numeric" {...text('tokenMinutes')} />
            </Field>
          </>
        )}
        {values.kind === 'aws_role' && (
          <>
            <Field
              label="Role ARN"
              required
              hint="For example arn:aws:iam::123456789012:role/agents."
              error={problems.roleArn}
            >
              <Input {...text('roleArn')} />
            </Field>
            <Field label="Region" required hint="For example eu-west-1." error={problems.region}>
              <Input {...text('region')} />
            </Field>
            <Field label="How to sign in to AWS">
              <RadioGroup
                value={values.awsAuth}
                onValueChange={(awsAuth) => {
                  setCredential(NO_CREDENTIAL);
                  change({ awsAuth: awsAuth as SourceValues['awsAuth'] });
                }}
              >
                <RadioGroupItem
                  value="web_identity"
                  label="Trust this installation"
                  description="AWS checks who asks, so no key is stored. You get the trust policy to paste next."
                />
                <RadioGroupItem
                  value="access_key"
                  label="Access key"
                  description="Of a user that may only assume the role. For installations that AWS cannot reach."
                />
              </RadioGroup>
            </Field>
            {values.awsAuth === 'access_key' && (
              <Field
                label="External ID"
                hint="Only if the trust policy of the role asks for one."
                error={problems.externalId}
              >
                <Input {...text('externalId')} />
              </Field>
            )}
            <Field
              label="Session name"
              hint="What CloudTrail shows. {sessionId} and {userId} stand for the session and its owner."
              error={problems.sessionName}
            >
              <Input {...text('sessionName')} />
            </Field>
            <Field
              label="Minutes that keys work"
              hint="From 15 to 720, and not more than the role allows."
              error={problems.minutes}
            >
              <Input inputMode="numeric" {...text('minutes')} />
            </Field>
            <Field
              label="Session policy"
              hint="An IAM policy in JSON. Keys can do only what both the role and this policy allow."
              error={problems.sessionPolicy}
            >
              <Textarea rows={3} className="font-mono text-xs" {...text('sessionPolicy')} />
            </Field>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={values.sessionTags}
                onCheckedChange={(checked) => {
                  change({ sessionTags: checked === true });
                }}
              />
              <span className="grid gap-1">
                Tag keys with organization, project, user and session
                <span className="text-xs text-muted-foreground">
                  CloudTrail shows them. The trust policy has to allow sts:TagSession.
                </span>
              </span>
            </label>
          </>
        )}
        {values.kind === 'aws_sso' && (
          <>
            <Field
              label="AWS access portal"
              required
              hint="Where people of your organization open AWS, for example https://example.awsapps.com/start."
              error={problems.startUrl}
            >
              <Input type="url" {...text('startUrl')} />
            </Field>
            <Field
              label="Region of the Identity Center"
              required
              hint="As its settings in AWS say, for example eu-west-1."
              error={problems.ssoRegion}
            >
              <Input {...text('ssoRegion')} />
            </Field>
            <Field
              label="Region"
              required
              hint="Where AWS programs in sessions work. Often another one."
              error={problems.region}
            >
              <Input {...text('region')} />
            </Field>
            {!exists && (
              <p className="text-sm text-muted-foreground">
                You sign in next, then choose the account and the permission set.
              </p>
            )}
          </>
        )}
        {values.kind === 'vpn_wireguard' && (
          <>
            <Field
              label="Server"
              required
              hint="Its public address and UDP port, for example vpn.example.com:51820."
              error={problems.endpoint}
            >
              <Input {...text('endpoint')} />
            </Field>
            <Field
              label="Public key of the server"
              required
              hint="What wg show prints for its interface."
              error={problems.serverPublicKey}
            >
              <Input className="font-mono" {...text('serverPublicKey')} />
            </Field>
            <Field
              label="Routes"
              required
              hint="Private ranges that machines reach through the network, for example 10.20.0.0/16. Everything else goes the usual way."
              error={problems.routes}
            >
              <Input {...text('routes')} />
            </Field>
            <Field
              label="First address of a machine"
              required
              hint="In the network, for example 10.70.0.10. The next machines get the addresses after it."
              error={problems.firstAddress}
            >
              <Input {...text('firstAddress')} />
            </Field>
            <Field
              label="Machines at the same time"
              hint="At most 64. Each address gets its own key pair, which you add to the server next."
              error={problems.machines}
            >
              <Input inputMode="numeric" {...text('machines')} />
            </Field>
            <Field
              label="DNS servers"
              hint="In the network, if it has names of its own."
              error={problems.dnsServers}
            >
              <Input {...text('dnsServers')} />
            </Field>
            <Field
              label="Domains"
              hint="Only names below these are looked up there, for example corp.example."
              error={problems.dnsDomains}
            >
              <Input {...text('dnsDomains')} />
            </Field>
          </>
        )}
        <CredentialInputs
          values={values}
          credential={credential}
          problems={problems}
          onChange={(next) => {
            setCredential((current) => ({ ...current, ...next }));
            setFound({});
          }}
        />
      </FormSection>
      {error !== null && !shown && (
        <Alert variant="destructive" title={failure}>
          {sentence(errorMessage(error))}
        </Alert>
      )}
      <SaveBar>
        {leave}
        <Button type="submit" loading={isPending}>
          {submitLabel}
        </Button>
      </SaveBar>
    </form>
  );
}

const CREDENTIAL_LABELS: Record<keyof CredentialValues, string> = {
  value: 'Value',
  token: 'Vault token',
  roleId: 'Role ID',
  secretId: 'Secret ID',
  accessKeyId: 'Access key ID',
  secretAccessKey: 'Secret access key',
  presharedKey: 'Preshared key',
};
const STORED = 'Stored encrypted and never shown again.';
const CREDENTIAL_HINTS: Partial<Record<keyof CredentialValues, string>> = {
  value: `It can have several lines, for example a key file. ${STORED}`,
  token: STORED,
  secretId: STORED,
  presharedKey: `Only if the server asks machines for one. ${STORED}`,
  secretAccessKey: `Of a user that may only assume the role. ${STORED}`,
};

function CredentialInputs({
  values,
  credential,
  problems,
  onChange,
}: {
  values: SourceValues;
  credential: CredentialValues;
  problems: SourceProblems;
  onChange: (next: Partial<CredentialValues>) => void;
}) {
  return credentialFields(values).map((field) => {
    const props = {
      value: credential[field],
      onChange: (event: { target: { value: string } }) => {
        onChange({ [field]: event.target.value });
      },
    };
    return (
      <Field
        key={field}
        label={CREDENTIAL_LABELS[field]}
        required={field !== 'presharedKey'}
        hint={CREDENTIAL_HINTS[field]}
        error={problems[field]}
      >
        {field === 'value' ? <SecretTextarea rows={3} {...props} /> : <SecretInput {...props} />}
      </Field>
    );
  });
}
