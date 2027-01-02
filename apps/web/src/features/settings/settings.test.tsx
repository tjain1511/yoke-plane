import {
  type HarnessAccountView,
  LATEST_VERSION,
  type Me,
  type ProviderProfileDetail,
  type RemovingProfile,
  type Role,
  SUPPORTED_HARNESS_VERSIONS,
} from '@yoke/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ME } from '../../demo/demo-data.ts';
import {
  ACCOUNT_IDS,
  demoAccountLimits,
  harnessAccounts,
  harnesses,
  listProfiles,
  PROFILE_IDS,
  providerDetails,
} from '../../demo/demo-settings.ts';
import { formatDateTime } from '../../lib/format.ts';
import { apiError, deferred, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { ACCOUNTS, answerSettings, HARNESSES, LIMITS, PROFILES } from '../../testing/settings-answers.ts';
// Loaded before the first test, see `renderApp`.
import './harness-accounts-page.tsx';
import './new-provider-page.tsx';
import './provider-page.tsx';
import './providers-page.tsx';
import './settings-page.tsx';

const SETTINGS = '/o/acme/settings';
const API = '/api/v1/orgs/acme';
const SECRET = 'synthetic-credential-0123456789';

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const open = (
  path: string,
  { role = 'admin', ...answers }: { role?: Role } & Parameters<typeof answerSettings>[1] = {},
) => {
  const server = answerSettings(new FakeServer(signedInAs(role)), answers);
  return { server, ...renderApp(`${SETTINGS}${path}`, server) };
};
const [local, refused, team, aws, railway] = providerDetails(Date.now());
const [own, shared] = harnessAccounts(Date.now());
if (!local || !refused || !team || !aws || !railway || !own || !shared) throw new Error('no examples');

/** What a new profile installs unless somebody changes it. */
const SUPPORTED = Object.entries(SUPPORTED_HARNESS_VERSIONS).map(([kind, version]) => ({ kind, version }));
const UNTESTED = 'New releases are not tested with the platform.';

const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });

/** Everything that outlives the form. */
const kept = (queryClient: QueryClient) =>
  JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map(({ state, queryKey }) => [state, queryKey]),
    queryClient
      .getMutationCache()
      .getAll()
      .map(({ state }) => state),
    Object.entries(localStorage),
    Object.entries(sessionStorage),
    document.body.innerHTML,
    [...document.querySelectorAll('input, textarea')].map((field) => (field as HTMLInputElement).value),
  ]);

const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
afterEach(() => {
  expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(SECRET);
});

describe('the overview', () => {
  it('shows every harness, what it can do, and whether one can use it', async () => {
    const { container } = open('');
    const list = await screen.findByRole('list', { name: 'Harnesses' });
    const [fake, claude, codex, antigravity] = within(list).getAllByRole('listitem');
    expect(fake).toHaveTextContent('Needs no account');
    expect(claude).toHaveTextContent('Enabled');
    expect(claude).toHaveTextContent(/API key, Stored subscription.*Asks for approval/);
    expect(claude).toHaveTextContent('2 accounts you can use');
    expect(codex).toHaveTextContent('Add an account');
    expect(screen.getByRole('link', { name: 'Add an account for Codex' })).toHaveAttribute(
      'href',
      `${SETTINGS}/harness-accounts?new=codex`,
    );
    expect(antigravity).toHaveTextContent('Not enabled');
    expect(antigravity).toHaveTextContent('Asks for approval');
    for (const [name, path] of [
      ['Connectors', 'connectors'],
      ['Rules and limits', 'rules'],
      ['Usage', 'usage'],
      ['Members', 'members'],
    ] as const) {
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', `${SETTINGS}/${path}`);
    }
    expect(await axeViolations(container)).toEqual([]);
  });

  it('tries again', async () => {
    const { server, user } = open('');
    server.on(HARNESSES, () => apiError(500, 'internal', 'The database is resting.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The database is resting.');
    server.on(HARNESSES, () => page(harnesses([])));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Harnesses' })).toBeInTheDocument();
  });

  it('offers viewers no accounts', async () => {
    open('', { role: 'viewer' });
    await screen.findByRole('list', { name: 'Harnesses' });
    expect(screen.queryByRole('link', { name: /account/i })).toBeNull();
    const navigation = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(navigation).getByRole('link', { name: 'Compute providers' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.queryByRole('link', { name: /connectors/i })).toBeNull();
  });
});

describe('compute providers', () => {
  it('shows a placeholder, then what each is, offers and has problems with', async () => {
    const answer = deferred<Response>();
    const server = answerSettings(new FakeServer());
    const list = await server.fetch(`${API}/provider-profiles`, {});
    server.on(PROFILES, () => answer.promise);
    const { container } = renderApp(`${SETTINGS}/providers`, server);
    expect(await screen.findByText('Loading the page')).toBeInTheDocument();
    answer.resolve(list);
    const rows = await screen.findByRole('list', { name: 'Compute providers' });
    const [first, second, third] = within(rows)
      .getAllByRole('listitem')
      .filter((row) => row.parentElement === rows);
    expect(first).toHaveTextContent('None, runs as a process');
    expect(second).toHaveTextContent('Validation failed');
    expect(second).toHaveTextContent('region: Daytona has no region "us-west-9"');
    expect(third).toHaveTextContent('Enabled');
    expect(third).toHaveTextContent('12 minutes ago');
    expect(within(rows).getByRole('link', { name: 'team-eu' })).toHaveAttribute(
      'href',
      `${SETTINGS}/providers/${PROFILE_IDS.team}`,
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each([
    ['admin', true],
    ['member', false],
    ['viewer', false],
  ] as const)('lets a %s add and change them: %s', async (role, allowed) => {
    const { server, router } = open('/providers', { role, profiles: [] });
    expect(await screen.findByText('No compute provider yet')).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Add provider' }).length > 0).toBe(allowed);

    server.on(`${PROFILES}/${team.id}`, () => Response.json(team));
    await router.navigate({
      to: '/o/$orgSlug/settings/providers/$profileId',
      params: { orgSlug: 'acme', profileId: team.id },
    });
    await screen.findByRole('list', { name: 'Versions' });
    expect(screen.queryByRole('button', { name: 'New version' }) !== null).toBe(allowed);
    expect(screen.queryAllByRole('button', { name: /^Validate/ }).length > 0).toBe(allowed);

    await router.navigate({ to: '/o/$orgSlug/settings/providers/new', params: { orgSlug: 'acme' } });
    expect(
      await heading(allowed ? 'Add a compute provider' : "You don't have permission"),
    ).toBeInTheDocument();
  });

  it('are added in four steps, with a detour when the provider refuses', async () => {
    const { server, user, router, queryClient, container } = open('/providers/new');
    let saved: ProviderProfileDetail | null = null;
    const answer = () => Response.json(saved);
    const [v1] = refused.versions;
    const [valid] = team.versions;
    if (!v1 || !valid) throw new Error('no example versions');
    const draft = { ...v1, validation: { state: 'draft' as const, checkedAt: null, problems: [] } };

    // Only what the API offers.
    expect(await screen.findByRole('radio', { name: 'Daytona' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Local' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(screen.getByRole('heading', { name: 'Settings of Daytona' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'sandbox-us');
    const note = screen.getByRole('textbox', { name: 'Note' });
    await user.click(note);
    await user.paste('x'.repeat(201));
    expect(await screen.findByText('The note can have at most 200 characters.')).toBeInTheDocument();
    await user.clear(note);
    await user.type(note, 'For quick questions ');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter the API key.')).toBeInTheDocument();
    await user.click(screen.getByLabelText(/^API key/));
    await user.paste(SECRET);
    const place = screen.getByRole('combobox', { name: 'Region' });
    // The nearest one, unless somebody wants another.
    await waitFor(() => {
      expect(place).toHaveValue('eu-central-fra-1');
    });
    await user.clear(place);
    expect(screen.getByText(/^The provider chooses where machines run/)).toBeInTheDocument();
    await user.type(place, 'us-west-9');
    await user.type(screen.getByRole('textbox', { name: 'Guaranteed memory (MiB)' }), 'lots');
    await user.clear(screen.getByRole('textbox', { name: 'Codex version' }));
    await user.type(screen.getByRole('textbox', { name: 'Codex version' }), 'newest');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter a whole number above 0.')).toBeInTheDocument();
    expect(screen.getByText('Enter an exact version, for example 1.2.3.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    expect(server.callsTo(`POST ${API}/provider-profiles`)).toEqual([]);

    const most = screen.getByRole('textbox', { name: 'Most CPU cores' });
    await user.type(most, '0.7');
    await user.clear(screen.getByRole('textbox', { name: 'Guaranteed memory (MiB)' }));
    await user.type(screen.getByRole('textbox', { name: 'Guaranteed memory (MiB)' }), '4096');
    await user.clear(screen.getByRole('textbox', { name: 'Codex version' }));
    await user.type(screen.getByRole('textbox', { name: 'Codex version' }), '1.2.3');
    expect(screen.getByText(/^Enter a multiple of 0.5 that is not less/)).toBeInTheDocument();
    await user.clear(most);
    await user.type(most, '64');
    server.on(`POST ${API}/provider-profiles`, () => {
      saved = { ...refused, validation: draft.validation, versions: [draft] };
      return Response.json(saved, { status: 201 });
    });
    server.on(`${PROFILES}/${refused.id}`, answer);
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('heading', { name: 'Validate sandbox-us' })).toHaveFocus();
    expect(server.callsTo(`POST ${API}/provider-profiles`)[0]?.body).toEqual({
      kind: 'daytona',
      name: 'sandbox-us',
      note: 'For quick questions',
      config: {
        region: 'us-west-9',
        cpuMax: 64,
        memoryMib: 4096,
        harnesses: SUPPORTED.map((item) => (item.kind === 'codex' ? { ...item, version: '1.2.3' } : item)),
      },
      credentials: { apiKey: SECRET },
    });
    expect(kept(queryClient)).not.toContain(SECRET);
    expect(router.state.location.href).toBe(`${SETTINGS}/providers/new?profile=${refused.id}`);

    server.on(`POST ${API}/provider-profiles/${refused.id}/validate`, () => {
      saved = refused;
      return answer();
    });
    await user.click(screen.getByRole('button', { name: 'Validate: version 1' }));
    expect(await screen.findByText('region: Daytona has no region "us-west-9"')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Change the settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'New version of sandbox-us' });
    const region = within(dialog).getByRole('combobox', { name: 'Region' });
    expect(region).toHaveValue('us-west-9');
    await user.click(within(dialog).getByRole('button', { name: 'Create version' }));
    expect(await within(dialog).findByText('Change a setting or enter a new API key.')).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.clear(region);
    await user.type(region, 'eu');
    server.on(`POST ${API}/provider-profiles/${refused.id}/versions`, () => {
      saved = { ...refused, versions: [{ ...draft, version: 2, current: false }, v1] };
      return Response.json(saved, { status: 201 });
    });
    await user.click(within(dialog).getByRole('button', { name: 'Create version' }));
    server.on(`POST ${API}/provider-profiles/${refused.id}/validate`, () => {
      saved = { ...refused, versions: [{ ...valid, version: 2, current: false }, v1] };
      return answer();
    });
    await user.click(await screen.findByRole('button', { name: 'Validate: version 2' }));
    expect(server.callsTo(`POST ${API}/provider-profiles/${refused.id}/versions`)[0]?.body).toEqual({
      config: { region: 'eu', cpu: 16 },
    });

    expect(await screen.findByRole('heading', { name: 'Enable sandbox-us' })).toBeInTheDocument();
    expect(screen.getByLabelText('What version 2 offers')).toHaveTextContent('4 CPU, 8 GiB');
    server.on(`POST ${API}/provider-profiles/${refused.id}/enable`, () => {
      saved = { ...team, id: refused.id, name: refused.name };
      return answer();
    });
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('running machines are left alone');
    await user.click(within(confirm).getByRole('button', { name: 'Enable' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${SETTINGS}/providers/${refused.id}`);
    });
    expect(server.callsTo(`POST ${API}/provider-profiles/${refused.id}/enable`)[0]?.body).toEqual({
      version: 2,
    });
  });

  it('install the supported versions, others, the newest or none', async () => {
    const { server, user, container } = open('/providers/new');
    server.on(`POST ${API}/provider-profiles`, () => apiError(409, 'conflict', 'this name is taken'));
    const create = async () => {
      const before = server.callsTo(`POST ${API}/provider-profiles`).length;
      await user.type(screen.getByLabelText(/^API key/), SECRET);
      await user.click(screen.getByRole('button', { name: 'Create' }));
      await waitFor(() => {
        expect(server.callsTo(`POST ${API}/provider-profiles`)).toHaveLength(before + 1);
      });
      return server.callsTo(`POST ${API}/provider-profiles`)[before]?.body;
    };
    const installing = (harnesses: unknown) =>
      expect.objectContaining({ config: { region: 'eu-central-fra-1', harnesses } }) as unknown;
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'team-eu');

    const codex = screen.getByRole('textbox', { name: 'Codex version' });
    const latest = screen.getByRole('switch', { name: 'Always latest: Codex' });
    expect(codex).toHaveValue('0.179.0');
    expect(screen.getAllByRole('switch')).toHaveLength(SUPPORTED.length);
    for (const each of screen.getAllByRole('switch')) expect(each).not.toBeChecked();
    expect(screen.queryByText(UNTESTED)).toBeNull();
    expect(await create()).toEqual(installing(SUPPORTED));

    await user.click(latest);
    expect(latest).toBeChecked();
    expect(latest).toHaveAccessibleDescription(UNTESTED);
    expect(codex).toBeDisabled();
    expect(codex).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Claude Code version' })).toBeEnabled();
    expect(await axeViolations(container)).toEqual([]);
    expect(await create()).toEqual(
      installing(
        SUPPORTED.map((item) => (item.kind === 'codex' ? { ...item, version: LATEST_VERSION } : item)),
      ),
    );

    await user.click(latest);
    expect(codex).toBeEnabled();
    expect(codex).toHaveValue('0.179.0');
    expect(screen.queryByText(UNTESTED)).toBeNull();
    expect(await create()).toEqual(installing(SUPPORTED));

    await user.clear(codex);
    expect(await create()).toEqual(installing(SUPPORTED.filter(({ kind }) => kind !== 'codex')));
  });

  it('take the newest release only from the switch, which also ends a problem with the version', async () => {
    const { user } = open('/providers/new');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'team-eu');
    await user.type(screen.getByLabelText(/^API key/), SECRET);
    const codex = screen.getByRole('textbox', { name: 'Codex version' });
    await user.clear(codex);
    await user.type(codex, LATEST_VERSION);
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Turn on Always latest instead.')).toBeInTheDocument();
    expect(codex).toBeInvalid();
    await user.click(screen.getByRole('switch', { name: 'Always latest: Codex' }));
    await waitFor(() => {
      expect(codex).toBeValid();
    });
  });

  it('keep what a profile installs in its next version', async () => {
    const [version] = team.versions;
    if (!version) throw new Error('no example version');
    const installs = (harnesses: { harnesses?: unknown }): ProviderProfileDetail => ({
      ...team,
      versions: [{ ...version, config: { region: 'eu', ...harnesses } }],
    });
    const { server, user, unmount } = open(`/providers/${team.id}`);
    server.on(`${PROFILES}/${team.id}`, () => Response.json(installs({})));
    await user.click(await screen.findByRole('button', { name: 'New version' }));
    const without = within(await screen.findByRole('dialog'));
    for (const name of ['Claude Code', 'Codex', 'Antigravity']) {
      expect(without.getByRole('textbox', { name: `${name} version` })).toHaveValue('');
      expect(without.getByRole('switch', { name: `Always latest: ${name}` })).not.toBeChecked();
    }
    unmount();

    const { server: next, user: person } = open(`/providers/${team.id}`);
    next.on(`${PROFILES}/${team.id}`, () =>
      Response.json(installs({ harnesses: [{ kind: 'codex', version: LATEST_VERSION }] })),
    );
    expect(await screen.findByLabelText('Settings of version 2')).toHaveTextContent(
      'Installs CodexAlways latest',
    );
    await person.click(screen.getByRole('button', { name: 'New version' }));
    const dialog = within(await screen.findByRole('dialog'));
    const codex = dialog.getByRole('textbox', { name: 'Codex version' });
    expect(dialog.getByRole('switch', { name: 'Always latest: Codex' })).toBeChecked();
    expect(codex).toBeDisabled();
    expect(codex).toHaveValue('');
    expect(dialog.getByText(UNTESTED)).toBeInTheDocument();
    await person.click(dialog.getByRole('button', { name: 'Create version' }));
    expect(await dialog.findByText('Change a setting or enter a new API key.')).toBeInTheDocument();

    await person.click(dialog.getByRole('switch', { name: 'Always latest: Codex' }));
    expect(codex).toHaveValue('0.179.0');
    next.on(`POST ${API}/provider-profiles/${team.id}/versions`, () => Response.json(team, { status: 201 }));
    await person.click(dialog.getByRole('button', { name: 'Create version' }));
    await waitFor(() => {
      expect(next.callsTo(`POST ${API}/provider-profiles/${team.id}/versions`)[0]?.body).toEqual({
        config: { region: 'eu', harnesses: [{ kind: 'codex', version: '0.179.0' }] },
      });
    });
  });

  it('ask for what AWS EC2 needs, and say what an operator has to prepare', async () => {
    const { server, user, queryClient, container } = open('/providers/new');
    await user.click(await screen.findByRole('radio', { name: 'AWS EC2' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText(/Machines need a public address/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'EC2 actions to allow' }));
    expect(screen.getByRole('group', { name: 'IAM actions' })).toHaveTextContent('ec2:TerminateInstances');
    expect(await axeViolations(container)).toEqual([]);

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'aws-ireland');
    const region = screen.getByRole('combobox', { name: 'Region' });
    await waitFor(() => {
      expect(region).toHaveValue('eu-west-1');
    });
    await user.clear(region);
    await user.type(screen.getByRole('textbox', { name: 'Disk (GiB)' }), '4');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter an AWS region, for example eu-west-1.')).toBeInTheDocument();
    expect(screen.getByText('Enter the secret access key.')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number from 8 to 1000.')).toBeInTheDocument();
    // Optional, so an empty one is no problem.
    expect(screen.getByLabelText('Session token')).toBeValid();

    await user.type(region, 'us-east-1');
    expect(screen.getByText(/^Virginia is about 78 ms away/)).toBeInTheDocument();
    await user.clear(region);
    await user.type(region, 'eu-west-1');
    await user.clear(screen.getByRole('textbox', { name: 'Disk (GiB)' }));
    await user.type(screen.getByRole('textbox', { name: 'Disk (GiB)' }), '24');
    await user.type(screen.getByLabelText(/^Access key ID/), 'synthetic-id');
    await user.type(screen.getByLabelText(/^Secret access key/), SECRET);
    server.on(`POST ${API}/provider-profiles`, () =>
      Response.json(
        {
          error: {
            code: 'validation_failed',
            message: 'the request is not valid',
            details: { fields: [{ path: 'credentials.accessKeyId', message: 'not a key of AWS' }] },
          },
        },
        { status: 400 },
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('not a key of AWS')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Secret access key/)).toHaveValue('');
    expect(server.callsTo(`POST ${API}/provider-profiles`)[0]?.body).toEqual({
      kind: 'aws-ec2',
      name: 'aws-ireland',
      config: { region: 'eu-west-1', volumeGib: 24, harnesses: SUPPORTED },
      credentials: { accessKeyId: 'synthetic-id', secretAccessKey: SECRET },
    });
    expect(kept(queryClient)).not.toContain(SECRET);
  });

  it('show what each kind can do, and rotate all parts of a credential together', async () => {
    const { server, user, router } = open(`/providers/${railway.id}`);
    server.on(`${PROFILES}/${railway.id}`, () => Response.json(railway));
    server.on(`${PROFILES}/${aws.id}`, () => Response.json(aws));
    const offers = await screen.findByLabelText('What version 1 offers');
    expect(offers).toHaveTextContent('Not possible, idle machines are destroyed');
    expect(offers).toHaveTextContent('At most 2 hours, renewed while a session lives');
    expect(screen.getByLabelText('Settings of version 1')).toHaveTextContent('Token5e90ab17');

    await router.navigate({
      to: '/o/$orgSlug/settings/providers/$profileId',
      params: { orgSlug: 'acme', profileId: aws.id },
    });
    expect(await screen.findByText('eu-west-1')).toBeInTheDocument();
    expect(screen.getByLabelText('Settings of version 1')).toHaveTextContent('Access keyc81e02fa');
    await user.click(screen.getByRole('button', { name: 'New version' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('New access key ID'), 'synthetic-id');
    await user.click(within(dialog).getByRole('button', { name: 'Create version' }));
    expect(await within(dialog).findByText('Enter the secret access key.')).toBeInTheDocument();
    expect(server.callsTo(`POST ${API}/provider-profiles/${aws.id}/versions`)).toEqual([]);
  });

  it('say when their machines are far away', async () => {
    const { server } = open(`/providers/${aws.id}`);
    const far = {
      ...aws,
      versions: aws.versions.map((item) => ({ ...item, config: { region: 'ap-southeast-1' } })),
    };
    server.on(`${PROFILES}/${aws.id}`, () => Response.json(far));
    const title = await screen.findByText('Terminals and desktops could be faster');
    expect(title.parentElement).toHaveTextContent(/Singapore is about 171 ms away.*The nearest is eu-west-1/);
  });

  it('clear the key when the API refuses the profile, and say what was wrong', async () => {
    const { server, user, queryClient } = open('/providers/new');
    server.on(`POST ${API}/provider-profiles`, () => apiError(409, 'conflict', 'this name is taken'));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'team-eu');
    await user.type(screen.getByLabelText(/^API key/), SECRET);
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('this name is taken')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeInvalid();
    expect(screen.getByLabelText(/^API key/)).toHaveValue('');
    expect(kept(queryClient)).not.toContain(SECRET);
  });

  it('show their versions, and rotate the key with a warning', async () => {
    const { server, user, container, queryClient } = open(`/providers/${team.id}`);
    server.on(`${PROFILES}/${team.id}`, () => Response.json(team));
    const versions = await screen.findByRole('list', { name: 'Versions' });
    expect(within(versions).getByText('Used by new sessions')).toBeInTheDocument();
    expect(screen.getByLabelText('Settings of version 2')).toHaveTextContent('Installs Codex0.179.0');
    // Version 1 passed validation too, so one can go back.
    expect(within(versions).getByRole('button', { name: 'Enable: version 1' })).toBeInTheDocument();
    expect(within(versions).queryByRole('button', { name: 'Enable: version 2' })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'New version' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('must belong to the same provider account');
    server.on(`POST ${API}/provider-profiles/${team.id}/versions`, () =>
      Response.json(team, { status: 201 }),
    );
    await user.type(within(dialog).getByLabelText('New API key'), SECRET);
    await user.click(within(dialog).getByRole('button', { name: 'Create version' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(server.callsTo(`POST ${API}/provider-profiles/${team.id}/versions`)[0]?.body).toEqual({
      credentials: { apiKey: SECRET },
    });
    expect(kept(queryClient)).not.toContain(SECRET);
  });

  it('are renamed in a dialog that says what is wrong with the name', async () => {
    const RENAME = `PATCH ${API}/provider-profiles/${team.id}`;
    const { server, user } = open(`/providers/${team.id}`);
    server
      .on(`${PROFILES}/${team.id}`, () => Response.json(team))
      .on(RENAME, () => apiError(409, 'conflict', 'a provider profile with this name already exists'));
    await user.click(await screen.findByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename team-eu' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    expect(name).toHaveValue('team-eu');
    await user.clear(name);
    await user.keyboard('{Enter}');
    expect(await within(dialog).findByText('Enter a name.')).toBeInTheDocument();
    expect(server.callsTo(RENAME)).toEqual([]);

    await user.type(name, 'local{Enter}');
    const taken = 'A provider profile with this name already exists.';
    expect(await within(dialog).findByText(taken)).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.type(name, '-eu ');
    expect(within(dialog).queryByText(taken)).toBeNull();

    let answer: (response: Response) => void = () => undefined;
    server.on(RENAME, () => new Promise<Response>((resolve) => (answer = resolve)));
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /Rename/ })).toHaveAttribute('aria-busy', 'true');
    });
    expect(server.callsTo(RENAME).at(-1)?.body).toEqual({ name: 'local-eu' });
    answer(Response.json({ ...team, name: 'local-eu' }));
    expect(await heading(/^local-eu/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('are not renamed by members', async () => {
    const { server } = open(`/providers/${team.id}`, { role: 'member' });
    server.on(`${PROFILES}/${team.id}`, () => Response.json(team));
    await heading(/^team-eu/);
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('have a note that is changed in a dialog and can be removed', async () => {
    const CHANGE = `PATCH ${API}/provider-profiles/${team.id}`;
    const { server, user } = open(`/providers/${team.id}`);
    server
      .on(`${PROFILES}/${team.id}`, () => Response.json(team))
      .on(CHANGE, () => apiError(500, 'internal', 'Not now.'));
    await user.click(await screen.findByRole('button', { name: 'Edit note' }));
    const dialog = await screen.findByRole('dialog', { name: 'Note on team-eu' });
    expect(dialog).toHaveAccessibleDescription(/4 to 16 vCPU · 4 to 32 GiB · from 10 GiB disk · eu/);
    const field = within(dialog).getByRole('textbox', { name: 'Note' });
    expect(field).toHaveValue(team.note);
    expect(field).toHaveAttribute('maxlength', '200');
    expect(await axeViolations(dialog)).toEqual([]);
    await user.clear(field);
    await user.type(field, ' For quick questions ');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Not now.')).toBeInTheDocument();

    server.on(CHANGE, ({ body }) => Response.json({ ...team, ...(body as object) }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('For quick questions')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit note' }));
    await user.clear(await screen.findByRole('textbox', { name: 'Note' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Add a note' })).toBeInTheDocument();
    expect(server.callsTo(CHANGE).map(({ body }) => body)).toEqual([
      ...[{ note: 'For quick questions' }, { note: 'For quick questions' }, { note: null }],
    ]);
  });

  it('show their note to members, who cannot change it', async () => {
    const { server } = open(`/providers/${team.id}`, { role: 'member' });
    server.on(`${PROFILES}/${team.id}`, () => Response.json(team));
    expect(await screen.findByText(team.note ?? '')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /note/ })).toBeNull();
  });

  it('are disabled after an explanation, and say when that fails', async () => {
    const { server, user } = open(`/providers/${team.id}`);
    server
      .on(`${PROFILES}/${team.id}`, () => Response.json(team))
      .on(`POST ${API}/provider-profiles/${team.id}/disable`, () => apiError(500, 'internal', 'Not now.'));
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Disable team-eu?' });
    expect(dialog).toHaveTextContent('Sessions with a running machine are left alone');
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }));
    expect(await within(dialog).findByText('Not now.')).toBeInTheDocument();
    server.on(`POST ${API}/provider-profiles/${team.id}/disable`, () =>
      Response.json({ ...team, disabled: true }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }));
    expect(await screen.findByText('New sessions cannot use this provider')).toBeInTheDocument();
  });

  describe('that are deleted', () => {
    const REMOVE = `DELETE ${API}/provider-profiles/${team.id}`;
    const openTeam = async (profile: ProviderProfileDetail = team) => {
      const view = open(`/providers/${team.id}`);
      view.server.on(`${PROFILES}/${team.id}`, () => Response.json(profile));
      await view.user.click(await screen.findByRole('button', { name: 'Delete' }));
      return { ...view, dialog: await screen.findByRole('alertdialog', { name: 'Delete team-eu?' }) };
    };
    const removing = (profile: Partial<RemovingProfile> = {}): RemovingProfile => ({
      id: team.id,
      kind: team.kind,
      name: team.name,
      credentialsReplaced: false,
      error: null,
      requestedAt: new Date().toISOString(),
      ...profile,
    });
    const listed = (...profiles: RemovingProfile[]) => Response.json(listProfiles([local], profiles));
    const rowOf = async (name: string) => {
      const row = (await screen.findByRole('heading', { level: 2, name })).closest('li');
      if (!row) throw new Error('no row');
      return row;
    };

    it.each([
      ['admin', true],
      ['member', false],
      ['viewer', false],
    ] as const)('can be deleted by a %s: %s', async (role, allowed) => {
      const { server, router } = open('/providers', { role });
      server.on(PROFILES, () => listed(removing())).on(`${PROFILES}/${team.id}`, () => Response.json(team));
      expect(await rowOf('team-eu')).toHaveTextContent('Removing…');
      expect(screen.queryByRole('button', { name: /^Remove anyway/ }) !== null).toBe(allowed);
      await router.navigate({
        to: '/o/$orgSlug/settings/providers/$profileId',
        params: { orgSlug: 'acme', profileId: team.id },
      });
      await screen.findByRole('list', { name: 'Versions' });
      expect(screen.queryByRole('button', { name: 'Delete' }) !== null).toBe(allowed);
    });

    it('say what is in the way, and lead back to the list once it is gone', async () => {
      const { server, user, router, dialog } = await openTeam();
      const message = 'the provider profile is still in use (1 machine not destroyed yet)';
      server.on(REMOVE, () => apiError(409, 'conflict', message));
      expect(dialog).not.toHaveTextContent('cannot be found');
      expect(await axeViolations(dialog)).toEqual([]);
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      expect(await within(dialog).findByText(message)).toBeInTheDocument();

      server.on(PROFILES, () => listed()).on(REMOVE, () => Response.json({ state: 'removed' }));
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(`${SETTINGS}/providers`);
      });
      expect(await screen.findByText('team-eu was deleted')).toBeInTheDocument();
      await rowOf('Local');
      expect(screen.queryByRole('heading', { level: 2, name: 'team-eu' })).toBeNull();
    });

    it('stay in the list while their provider is cleaned up', async () => {
      const { server, user, dialog } = await openTeam();
      server.on(PROFILES, () => listed(removing())).on(REMOVE, () => Response.json({ state: 'removing' }));
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('team-eu is being removed')).toBeInTheDocument();
      expect(await rowOf('team-eu')).toHaveTextContent('Removing…');
    });

    it('warn that machines in an earlier account cannot be found', async () => {
      const { dialog } = await openTeam({ ...team, credentialsReplaced: true });
      expect(dialog).toHaveTextContent('machines in an earlier Daytona account cannot be found');
      expect(await axeViolations(dialog)).toEqual([]);
    });

    it.each([
      [
        'daytona',
        'Keep this API key active at Daytona until removal finishes.',
        'Leftover machines should expire by themselves, which can take days. Check the console.',
      ],
      [
        'railway',
        'Keep this token active at Railway until removal finishes.',
        'Leftover machines should expire by themselves, which can take days. Check the console.',
      ],
      [
        'aws-ec2',
        'Keep this access key active at AWS EC2 until removal finishes.',
        'Stopped instances do not expire. Check the EC2 console and terminate them.',
      ],
      ['local', null, null],
    ] as const)('explain what %s still needs, and what may remain', async (kind, keep, warning) => {
      const error = 'the provider refused the credentials';
      const { server, user, container } = open('/providers');
      server.on(PROFILES, () => listed(removing({ kind, name: 'old', error })));
      const row = await rowOf('old');
      expect(row).toHaveTextContent(error);
      if (keep) expect(row).toHaveTextContent(keep);
      else expect(row).not.toHaveTextContent('Keep this');
      expect(within(row).queryByRole('link')).toBeNull();
      expect(await axeViolations(container)).toEqual([]);

      await user.click(within(row).getByRole('button', { name: 'Remove anyway: old' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Remove old anyway?' });
      expect(dialog).toHaveTextContent('Machines may remain');
      if (warning) expect(dialog).toHaveTextContent(warning);
      else expect(dialog).not.toHaveTextContent(/expire|console/);
      expect(await axeViolations(dialog)).toEqual([]);
    });

    it('are removed without the cleanup when somebody insists', async () => {
      const removeNow = `POST ${API}/provider-profiles/${team.id}/remove-now`;
      const { server, user } = open('/providers');
      server
        .on(PROFILES, () => listed(removing()))
        .on(removeNow, () => apiError(500, 'internal', 'Not now.'));
      await user.click(await screen.findByRole('button', { name: 'Remove anyway: team-eu' }));
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'Remove anyway' }));
      expect(await within(dialog).findByText('Not now.')).toBeInTheDocument();
      server.on(removeNow, () => {
        server.on(PROFILES, () => listed());
        return Response.json({ state: 'removed' });
      });
      await user.click(within(dialog).getByRole('button', { name: 'Remove anyway' }));
      expect(await screen.findByText('team-eu was removed')).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.queryByRole('heading', { level: 2, name: 'team-eu' })).toBeNull();
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('are simply gone when the cleanup was faster than the person', async () => {
      const { server, user } = open('/providers');
      server.on(PROFILES, () => listed(removing({ name: 'old' })));
      await user.click(await screen.findByRole('button', { name: 'Remove anyway: old' }));
      server
        .on(PROFILES, () => listed())
        .on(`POST ${API}/provider-profiles/${team.id}/remove-now`, () => apiError(404, 'not_found'));
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'Remove anyway' }));
      expect(await screen.findByText('old was removed')).toBeInTheDocument();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('are asked for every 10 seconds until none is left', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { server } = open('/providers');
        server.on(PROFILES, () => listed(removing()));
        await rowOf('team-eu');
        const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
        const asked = () => server.callsTo(PROFILES).length;
        const before = asked();
        await wait(10_000);
        expect(asked()).toBe(before + 1);
        server.on(PROFILES, () => listed());
        await wait(10_000);
        await waitFor(() => {
          expect(screen.queryByRole('heading', { level: 2, name: 'team-eu' })).toBeNull();
        });
        const last = asked();
        await wait(30_000);
        expect(asked()).toBe(last);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('explain an address that leads nowhere', async () => {
    const { server } = open(`/providers/${team.id}`);
    server.on(`${PROFILES}/${team.id}`, () => apiError(404, 'not_found'));
    expect(await heading('Compute provider not found')).toBeInTheDocument();
  });
});

describe('harness accounts', () => {
  it('are listed by whose they are', async () => {
    const { container } = open('/harness-accounts');
    const [yours] = await screen.findAllByRole('list', { name: 'Yours' });
    expect(yours).toHaveTextContent(
      /My Claude plan.*Active.*Claude Code.*Stored subscription.*91c40e7b.*4 minutes ago/,
    );
    const [shared] = screen.getAllByRole('list', { name: 'The organization’s' });
    expect(shared).toHaveTextContent(/Acme shared key.*API key.*0d5e22a8.*Never/);
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each([
    ['admin', true],
    ['member', false],
  ] as const)('let a %s change those of the organization: %s', async (role, allowed) => {
    open('/harness-accounts', { role });
    expect(await screen.findByRole('button', { name: 'Rotate My Claude plan' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Acme shared key' }) !== null).toBe(allowed);
  });

  it('show how much of a plan is used, how old that is, and when it resets', async () => {
    const { container } = open('/harness-accounts');
    const limits = within(await screen.findByRole('region', { name: 'Limits of subscriptions' }));
    expect(limits.getByRole('heading', { name: 'My Claude plan' })).toBeInTheDocument();
    expect(limits.getByRole('meter', { name: '5-hour limit' })).toHaveAttribute('aria-valuetext', '86% used');
    expect(limits.getAllByText(/^Resets/).map(({ textContent }) => textContent)).toEqual([
      'Resets in 1 hour',
      expect.stringMatching(/^Resets in (2|3) days$/),
    ]);
    expect(limits.getAllByText(/^Seen/)[0]).toHaveTextContent('Seen 4 minutes ago');
    expect(await limits.findByText(/the login stored for Claude Code cannot read them/)).toBeInTheDocument();
    expect(limits.getByText(/^5-hour limit last reached on .*, reset on/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('say what is old, what has reset, and what only Yoke counted', async () => {
    const { server } = open('/harness-accounts');
    const [plan] = demoAccountLimits(Date.now(), 'me');
    const [window] = plan?.windows ?? [];
    if (!plan || !window) throw new Error('no example plan');
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const windows = [
      { ...window, resetsAt: at(-1) },
      { ...window, id: 'seven_day', minutes: 10_080, resetsAt: at(40), observedAt: at(-20) },
    ];
    const counted = [
      { minutes: 300, tokens: 12_300 },
      { minutes: 10_080, tokens: 4_000_000 },
    ];
    const silent = { ...plan, account: { ...plan.account, id: PROFILE_IDS.team }, windows: [], counted };
    server.on(LIMITS, () => page([{ ...plan, windows }, silent]));
    expect(await screen.findByText(/^Has reset since it was last seen/)).toBeInTheDocument();
    expect(screen.getByText('May be out of date')).toBeInTheDocument();
    expect(screen.queryByRole('meter', { name: '5-hour limit' })).toBeNull();
    expect(screen.getByText('Counted by Yoke, not the vendor’s number.')).toBeInTheDocument();
    expect(screen.getByText('12.3K tokens')).toBeInTheDocument();
  });

  it('say until when a shared one rests, and why', async () => {
    const until = new Date(Date.now() + 7_200_000).toISOString();
    const accounts = harnessAccounts(Date.now()).map((account) =>
      account.scope === 'organization'
        ? { ...account, rest: { until, reason: 'rate_limit' as const } }
        : account,
    );
    const { container } = open('/harness-accounts', { accounts });
    const table = await screen.findByRole('list', { name: 'The organization’s' });
    expect(within(table).getByText('Resting')).toBeInTheDocument();
    expect(table).toHaveTextContent(
      `Until ${formatDateTime(until)}, because its vendor reported a limit. Pools skip it.`,
    );
    expect(within(screen.getByRole('list', { name: 'Yours' })).getByText('Active')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('are nothing for viewers', async () => {
    const { server, container } = open('/harness-accounts', { role: 'viewer' });
    expect(await heading("You don't have permission")).toBeInTheDocument();
    expect(server.callsTo(ACCOUNTS)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('are added with what the harness needs, and the credential is kept nowhere', async () => {
    const { server, user, router, queryClient } = open('/harness-accounts', { accounts: [] });
    let accounts: HarnessAccountView[] = [];
    server.on(ACCOUNTS, () => page(accounts));
    await screen.findByText('No harness account yet');
    await user.click(
      within(screen.getByRole('main')).getAllByRole('link', { name: 'Add account' }).at(-1) ?? document.body,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Add a harness account' });
    expect(await within(dialog).findByRole('combobox', { name: 'Harness' })).toHaveTextContent('Claude Code');
    expect(within(dialog).getByText(/Sign-in inside the session is not available/)).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);

    await user.click(within(dialog).getByRole('radio', { name: 'Stored subscription' }));
    const token = within(dialog).getByRole('textbox', { name: 'Token' });
    expect(token).toHaveAccessibleDescription(/claude setup-token/);
    await user.click(within(dialog).getByRole('button', { name: 'Add account' }));
    expect(await within(dialog).findByText('Paste the credential.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter a label.')).toBeInTheDocument();

    await user.type(within(dialog).getByRole('textbox', { name: 'Label' }), 'Mine');
    await user.click(token);
    await user.paste(`${SECRET}\n`);
    server.on(`POST ${API}/harness-accounts`, () =>
      Response.json(
        {
          error: {
            code: 'validation_failed',
            message: 'the request is not valid',
            details: { fields: [{ path: 'credential', message: 'this is not a token' }] },
          },
        },
        { status: 400 },
      ),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add account' }));
    expect(await within(dialog).findByText('this is not a token')).toBeInTheDocument();
    expect(token).toHaveValue('');
    expect(kept(queryClient)).not.toContain(SECRET);

    await user.click(token);
    await user.paste(SECRET);
    server.on(`POST ${API}/harness-accounts`, () => {
      accounts = [own];
      return Response.json(own, { status: 201 });
    });
    await user.click(within(dialog).getByRole('button', { name: 'Add account' }));
    expect(await screen.findByRole('button', { name: 'Rotate My Claude plan' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.callsTo(`POST ${API}/harness-accounts`).at(-1)?.body).toEqual({
      harness: 'claude-code',
      scope: 'personal',
      mode: 'subscription_stored',
      label: 'Mine',
      credential: SECRET,
    });
    expect(kept(queryClient)).not.toContain(SECRET);
    expect(router.state.location.href).not.toContain(SECRET);
  });

  it('of an organization can only be API keys', async () => {
    const { user } = open('/harness-accounts?new=codex');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('combobox', { name: 'Harness' })).toHaveTextContent('Codex');
    await user.click(within(dialog).getByRole('radio', { name: 'Stored subscription' }));
    expect(within(dialog).getByRole('textbox', { name: 'Login file' })).toHaveAccessibleDescription(
      /~\/\.codex\/auth\.json/,
    );
    const everyone = within(dialog).getByRole('radio', { name: 'Everyone in the organization' });
    expect(everyone).toHaveAccessibleDescription(/a subscription belongs to one person/);
    await user.click(everyone);
    expect(within(dialog).queryByRole('radio', { name: 'Stored subscription' })).toBeNull();
    expect(within(dialog).getByRole('radio', { name: 'API key' })).toBeChecked();
    expect(within(dialog).queryByRole('textbox', { name: 'Login file' })).toBeNull();
  });

  it('do not offer what the installation refuses, and say why', async () => {
    const installed = harnesses([]).map((harness) => ({
      ...harness,
      authModes: harness.authModes.map((item) =>
        item.mode === 'subscription_stored'
          ? { ...item, enabled: false, reason: 'they are switched off' }
          : item,
      ),
    }));
    open('/harness-accounts?new=true', { role: 'member', installed });
    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText('Stored subscription is not available: they are switched off.'),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: 'Stored subscription' })).toBeNull();
    // Only administrators add accounts for everybody.
    expect(within(dialog).queryByRole('radio', { name: /Everyone/ })).toBeNull();
  });

  it('are rotated and removed', async () => {
    const { server, user, queryClient } = open('/harness-accounts');
    const rotate = `POST ${API}/harness-accounts/${ACCOUNT_IDS.own}/rotate`;
    server.on(rotate, () => Response.json(own));
    await user.click(await screen.findByRole('button', { name: 'Rotate My Claude plan' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rotate My Claude plan' });
    expect(await axeViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('textbox', { name: 'Token' }));
    await user.paste(SECRET);
    await user.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    expect(await screen.findByText('My Claude plan has a new credential')).toBeInTheDocument();
    expect(server.callsTo(rotate)[0]?.body).toEqual({ credential: SECRET });
    expect(kept(queryClient)).not.toContain(SECRET);

    const remove = `DELETE ${API}/harness-accounts/${ACCOUNT_IDS.own}`;
    server.on(remove, () => {
      server.on(ACCOUNTS, () => page([shared]));
      return Response.json({ ...own, status: 'revoked' });
    });
    await user.click(screen.getByRole('button', { name: 'Remove My Claude plan' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('their next turn fails');
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('You have added no account of your own.')).toBeInTheDocument();
  });

  describe('signing in at the vendor', () => {
    const accounts = harnessAccounts(Date.now());
    const mine: HarnessAccountView = {
      ...own,
      id: PROFILE_IDS.team,
      harness: 'antigravity',
      mode: 'subscription_stored',
      label: 'My Google plan',
    };
    const installed = harnesses([...accounts, mine], { everything: true });
    const SIGN_INS = `${API}/harness-sign-ins`;
    const ONE = `${SIGN_INS}/${PROFILE_IDS.local}`;
    const started = {
      id: PROFILE_IDS.local,
      authorizationUrl: 'https://accounts.google.com/o/oauth2/auth?state=synthetic',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    };
    const failure = (reason: string, message: string) =>
      apiError(422, 'harness_sign_in_failed', message, { reason });

    async function atCode() {
      const opened = open('/harness-accounts?new=antigravity', { installed });
      const { server, user } = opened;
      server
        .on(`POST ${SIGN_INS}`, () => Response.json(started))
        .on(`DELETE ${ONE}`, () => new Response(null, { status: 204 }));
      const dialog = await screen.findByRole('dialog');
      const signIn = await within(dialog).findByRole('button', { name: 'Sign in with Antigravity' });
      await user.click(signIn);
      expect(await within(dialog).findByText('Enter a label.')).toBeInTheDocument();
      await user.type(within(dialog).getByRole('textbox', { name: 'Label' }), 'My Google plan');
      await user.click(signIn);
      const code = await within(dialog).findByRole('textbox', { name: 'Code' });
      return { ...opened, dialog, code };
    }

    it('opens the vendor’s page, takes the code, and adds the account', async () => {
      const { server, user, dialog, code, queryClient } = await atCode();
      expect(server.callsTo(`POST ${SIGN_INS}`)[0]?.body).toEqual({
        harness: 'antigravity',
        label: 'My Google plan',
      });
      const link = within(dialog).getByRole('link', { name: /Open Google’s sign-in/ });
      expect(link).toHaveAttribute('href', started.authorizationUrl);
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(await axeViolations(dialog)).toEqual([]);

      await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
      expect(code).toHaveAccessibleDescription(/Paste the code/);
      await user.click(code);
      await user.paste('two words');
      await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
      expect(code).toHaveAccessibleDescription(/This is not a code/);
      expect(server.callsTo(`POST ${ONE}`)).toHaveLength(0);

      server.on(`POST ${ONE}`, () =>
        Response.json({ step: 'done', email: 'person@example.test', account: mine }),
      );
      await user.clear(code);
      await user.click(code);
      await user.paste(` ${SECRET} `);
      await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
      expect(await screen.findByText('My Google plan was added')).toBeInTheDocument();
      // All of the text, because for a moment it is also part of what a screen reader gets.
      expect(
        screen.getByText('You signed in as person@example.test. New sessions can use it.'),
      ).toBeInTheDocument();
      expect(server.callsTo(`POST ${ONE}`)[0]?.body).toEqual({ code: SECRET });
      expect(kept(queryClient)).not.toContain(SECRET);
      // It is over already.
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(server.callsTo(`DELETE ${ONE}`)).toHaveLength(0);
    });

    it('asks which plan, and says why it did not work', async () => {
      const { server, user, dialog, code } = await atCode();
      const plans = ['Google AI Pro', 'Example Workspace'];
      server.on(`POST ${ONE}`, () =>
        Response.json({ step: 'choose_plan', email: 'person@example.test', plans }),
      );
      await user.type(code, SECRET);
      await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
      await user.click(await within(dialog).findByRole('radio', { name: 'Example Workspace' }));
      server.on(`POST ${ONE}`, () => failure('refused', 'not available in your country'));
      await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
      const alert = await within(dialog).findByRole('alert');
      expect(alert).toHaveTextContent('Not available in your country.');
      expect(server.callsTo(`POST ${ONE}`).at(-1)?.body).toEqual({ plan: 1 });

      await user.click(within(dialog).getByRole('button', { name: 'Start again' }));
      expect(within(dialog).getByRole('textbox', { name: 'Label' })).toHaveValue('My Google plan');
      server.on(`POST ${SIGN_INS}`, () => failure('unavailable', 'try again later'));
      await user.click(within(dialog).getByRole('button', { name: 'Sign in with Antigravity' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('paste a login instead');
      await user.click(within(dialog).getByRole('button', { name: 'Paste a token file instead' }));
      expect(within(dialog).getByRole('textbox', { name: 'Token file' })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Add account' })).toBeInTheDocument();
    });

    it('is cancelled when somebody leaves', async () => {
      const { server, user } = await atCode();
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(server.callsTo(`DELETE ${ONE}`)).toHaveLength(1);
      });
    });

    it('gives an account a new login', async () => {
      const { server, user } = open('/harness-accounts', { accounts: [...accounts, mine], installed });
      server
        .on(`POST ${SIGN_INS}`, () => Response.json(started))
        .on(`POST ${ONE}`, () => Response.json({ step: 'done', email: null, account: mine }));
      await user.click(await screen.findByRole('button', { name: 'Rotate My Google plan' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(await within(dialog).findByRole('button', { name: 'Sign in with Antigravity' }));
      await user.type(await within(dialog).findByRole('textbox', { name: 'Code' }), SECRET);
      await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
      expect(await screen.findByText('My Google plan has a new login')).toBeInTheDocument();
      expect(server.callsTo(`POST ${SIGN_INS}`)[0]?.body).toEqual({ accountId: mine.id });
    });
  });
});
