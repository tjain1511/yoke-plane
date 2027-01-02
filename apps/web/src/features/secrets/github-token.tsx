import type { SessionGithubToken, SettingView } from '@yoke/contracts';
import { GITHUB_TOKEN_VARIABLES } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, Checkbox, Panel, Section } from '@yoke/ui';
import { useId } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useGitAccounts } from '../../api/git-queries.ts';
import { useSettings, useUpdateSettings } from '../../api/governance-queries.ts';
import { sentence } from '../../lib/format.ts';
import { whose } from '../governance/setting-text.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { Variables } from './binding-list.tsx';

/** What everybody has to know who lets a session have it. */
const REACH =
  'It can do what the connection may do for you, in every repository that it reaches, not only in those of the session. The agent and everybody who may use the machine can read it.';

const KEY = 'git.machineToken';
const USER = { scope: 'user' } as const;
const find = (settings: readonly SettingView[], key: SettingView['key']) =>
  settings.find((setting) => setting.key === key)?.effective;

/** The rules about repositories that the token would pass by. Somebody has to have set them. */
function isLimited(settings: readonly SettingView[]): boolean {
  const reach = find(settings, 'git.repositoryAccess');
  const owners = find(settings, 'git.allowedOwners')?.value;
  const isChosen = reach?.source !== 'platform' || reach.lockedBy !== undefined || reach.cap !== undefined;
  return (reach?.value === 'selected' && isChosen) || (Array.isArray(owners) && owners.length > 0);
}

/** The switch of a person for all their sessions. */
export function GithubTokenSection() {
  const { slug, access } = useOrg();
  const accounts = useGitAccounts(slug, 'me', { enabled: access.useGitAccounts });
  const view = useSettings(slug, USER, { enabled: access.useGitAccounts });
  const update = useUpdateSettings(slug, USER);
  const id = useId();
  if (!access.useGitAccounts) return null;
  const account = accounts.data?.items.find(
    ({ host, status }) => host === 'github' && status === 'connected',
  );
  return (
    <Section
      title="From your GitHub connection"
      description="For gh, npm with private packages, git and scripts, without another connection."
    >
      <Panel>
        <Loaded query={view} failure="Your settings could not be loaded" headingAs="h3">
          {({ settings }) => {
            const setting = settings.find(({ key }) => key === KEY);
            if (!setting) return null;
            const { lockedBy, value } = setting.effective;
            return (
              <div className="flex items-start gap-2">
                <Checkbox
                  id={id}
                  aria-label={`Give your sessions ${GITHUB_TOKEN_VARIABLES.join(' and ')}`}
                  aria-describedby={`${id}-hint`}
                  checked={value === true}
                  disabled={!setting.editable}
                  aria-disabled={update.isPending}
                  onCheckedChange={(next) => {
                    if (!update.isPending) update.mutate([{ key: KEY, value: next === true }]);
                  }}
                />
                <div className="grid min-w-0 gap-1">
                  <label htmlFor={id} className="text-sm">
                    <Variables names={GITHUB_TOKEN_VARIABLES} />
                  </label>
                  <div id={`${id}-hint`} className="grid gap-1 text-xs text-muted-foreground wrap-anywhere">
                    {accounts.data && (
                      <p>
                        {account ? (
                          `From the account ${account.login}.`
                        ) : (
                          <>
                            Sessions get it once you{' '}
                            <Link
                              to="/o/$orgSlug/settings/git"
                              params={{ orgSlug: slug }}
                              className="underline underline-offset-4"
                            >
                              connect GitHub
                            </Link>
                            .
                          </>
                        )}
                      </p>
                    )}
                    <p>{REACH}</p>
                    {lockedBy && <p>Decided by {whose(lockedBy)}.</p>}
                    {value === true && isLimited(settings) && (
                      <p className="text-warning">
                        Sessions go without it, because the rules limit which repositories they reach.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            );
          }}
        </Loaded>
        {update.isError && (
          <Alert variant="destructive" title="It was not changed">
            {sentence(errorMessage(update.error))}
          </Alert>
        )}
      </Panel>
    </Section>
  );
}

/** Why a session goes without one that its owner has. */
const WITHOUT: Partial<Record<SessionGithubToken['state'], string>> = {
  setting: 'turned off in the settings',
  limited: 'left out, because the rules limit which repositories sessions reach',
  own_variable: 'left out, because another connection sets it',
};

/** The token in one session, with the switch for it. */
export function SessionGithubTokenRow({
  token: { state, account },
  canChange,
  busy,
  onChange,
}: {
  token: SessionGithubToken;
  canChange: boolean;
  busy: boolean;
  onChange: (wanted: boolean) => void;
}) {
  const id = useId();
  const why = WITHOUT[state];
  return (
    <div className="grid grid-cols-1 gap-2">
      <h5 className="text-xs text-muted-foreground">From the GitHub connection</h5>
      <div className="flex items-start gap-2">
        {canChange && (
          <Checkbox
            id={id}
            aria-label={`${GITHUB_TOKEN_VARIABLES.join(', ')} from the GitHub connection`}
            aria-describedby={`${id}-hint`}
            checked={state === 'given'}
            disabled={why !== undefined}
            aria-disabled={busy}
            onCheckedChange={(next) => {
              if (!busy) onChange(next === true);
            }}
          />
        )}
        <div className="grid min-w-0 gap-1">
          <label htmlFor={canChange ? id : undefined} className="text-sm">
            <Variables names={GITHUB_TOKEN_VARIABLES} />
          </label>
          <span id={`${id}-hint`} className="text-xs text-muted-foreground wrap-anywhere">
            From the account {account}
            {why !== undefined && `, ${why}`}
            {state === 'given' &&
              '. It reaches what that connection reaches, not only the repositories here.'}
            {state === 'off' && ', left out of this session'}
          </span>
        </div>
      </div>
    </div>
  );
}
