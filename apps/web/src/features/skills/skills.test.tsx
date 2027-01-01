import type { Me, Role, SkillDetail } from '@yoke/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { ME } from '../../demo/demo-data.ts';
import { createDemoSkills, SKILL_IDS, skillDetails } from '../../demo/demo-skills.ts';
import { apiError, FakeServer, type RecordedCall } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings } from '../../testing/settings-answers.ts';
import { defaultSkills, nameFrom, textOf } from './skills.ts';
// Loaded before the first test, see `renderApp`.
import './new-skill-page.tsx';
import './skill-page.tsx';
import './skills-page.tsx';

const PAGES = '/o/acme/settings/skills';
const API = '/api/v1/orgs/acme/skills';

const signedInAs = (role: Role): Me => ({
  ...ME,
  activeOrganizationSlug: 'acme',
  organizations: ME.organizations.map((organization) => ({ ...organization, role })),
});
const details = skillDetails(Date.now());
const [commit, handover, release] = details;
if (!commit || !handover || !release) throw new Error('no examples');

/** The pages, with the skills of the demo behind them unless a test answers itself. */
function open(
  path: string,
  { role = 'admin', skills = details }: { role?: Role; skills?: SkillDetail[] } = {},
) {
  const server = answerSettings(new FakeServer(signedInAs(role)), { skills });
  const demo = createDemoSkills(Date.now());
  const answer = (method: string, ...rest: string[]) => {
    const route = `${method} ${[API, ...rest].join('/')}`;
    server.on(route, ({ body }: RecordedCall) => {
      return demo.route(method, ['skills', ...rest], body) ?? apiError(500, 'internal');
    });
  };
  answer('POST');
  answer('GET', 'templates');
  answer('POST', 'look');
  answer('POST', 'read');
  for (const { id, ...skill } of skills) {
    server.on(`GET ${API}/${id}`, () => Response.json({ id, ...skill }));
    answer('GET', id, 'versions');
    answer('PATCH', id);
    answer('PUT', id, 'content');
    answer('DELETE', id);
  }
  return { server, ...renderApp(`${PAGES}${path}`, server) };
}
const bodies = (calls: RecordedCall[]) => calls.map(({ body }) => body);

describe('the list of skills', () => {
  it('says what each is for, where it came from and who has it', async () => {
    const { container } = open('');
    const rows = within(await screen.findByRole('list', { name: 'Skills' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/conventional-commit.*Shared.*Enabled.*On by default.*Written here.*3 .*1 file/),
      expect.stringMatching(/handover.*Personal.*Disabled.*Uploaded.*Instructions only/),
      expect.stringMatching(/release-website.*Project.*acme\/playbook\/skills\/release at 4f1c0de/),
      expect.stringMatching(/review-change.*Shared/),
    ]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('is closed to viewers, and offers the first one where there is none', async () => {
    const { unmount } = open('', { role: 'viewer' });
    expect(await screen.findByText(/member role to use skills/)).toBeInTheDocument();
    unmount();
    open('', { skills: [] });
    expect(await screen.findByText('No skill yet')).toBeInTheDocument();
  });
});

describe('a new skill', () => {
  it('is written from a template, and says what is missing first', async () => {
    const { server, user, container } = open('/new');
    await user.click(await screen.findByRole('button', { name: 'Add skill' }));
    expect(await screen.findByText('Give it a name.')).toBeInTheDocument();
    expect(screen.getByText('Say what it does.')).toBeInTheDocument();
    expect(screen.getByText('Write what the agent should do.')).toBeInTheDocument();
    expect(server.callsTo(`POST ${API}`)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'say-hello');
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Says hello.');
    await user.type(screen.getByRole('textbox', { name: 'Instructions' }), 'Say hello.');
    await user.click(screen.getByRole('radio', { name: 'Everyone in the organization' }));
    await user.click(screen.getByRole('switch', { name: 'On by default' }));
    await user.click(screen.getByRole('button', { name: 'Add skill' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`POST ${API}`))).toEqual([
        {
          ...{ from: 'written', name: 'say-hello', scope: 'organization', onByDefault: true },
          content: {
            ...{ description: 'Says hello.', whenToUse: '', instructions: 'Say hello.', files: [] },
          },
        },
      ]);
    });
  });

  it('keeps members from adding one for everybody', async () => {
    open('/new', { role: 'member' });
    expect(await screen.findByRole('radio', { name: 'Everyone in the organization' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Only me' })).toBeChecked();
  });

  it('can be one of several in a folder, under a name that fits', async () => {
    const { server, user } = open('/new');
    await user.click(await screen.findByRole('radio', { name: 'Upload' }));
    const file = new File(['---\nname: x\n---\n'], 'SKILL.md');
    await user.upload(screen.getByLabelText('Choose a folder'), file);
    const found = await screen.findByRole('list', { name: 'Skills that were found' });
    expect(bodies(server.callsTo(`POST ${API}/read`))).toEqual([
      { files: [{ path: 'SKILL.md', executable: false, content: btoa('---\nname: x\n---\n') }] },
    ]);
    expect(within(found).getByText(/Left out: allowed-tools/)).toBeInTheDocument();
    expect(within(found).getByRole('checkbox', { name: 'Add draft' })).toBeDisabled();
    await user.click(within(found).getByRole('checkbox', { name: 'Add Data Import' }));
    expect(within(found).getByRole('textbox', { name: 'Name of Data Import' })).toHaveValue('data-import');
    await user.click(within(found).getByRole('checkbox', { name: 'Add release' }));
    await user.click(screen.getByRole('button', { name: 'Add 2 skills' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`POST ${API}`))).toMatchObject([
        { from: 'upload', name: 'release', scope: 'personal' },
        { from: 'upload', name: 'data-import', scope: 'personal' },
      ]);
    });
    expect(await screen.findByText('2 skills were added')).toBeInTheDocument();
  });

  it('says why one was refused, and keeps it to try again', async () => {
    const { server, user } = open('/new');
    server.on(`POST ${API}`, () => apiError(409, 'conflict', 'a skill with this name already exists'));
    await user.click(await screen.findByRole('radio', { name: 'Upload' }));
    await user.upload(screen.getByLabelText('Choose a folder'), new File(['x'], 'SKILL.md'));
    const found = await screen.findByRole('list', { name: 'Skills that were found' });
    await user.click(within(found).getByRole('checkbox', { name: 'Add release' }));
    await user.click(screen.getByRole('button', { name: 'Add skill' }));
    expect(await within(found).findByText(/already exists/)).toBeInTheDocument();
    expect(within(found).getByRole('textbox', { name: 'Name of release' })).toHaveValue('release');
  });
});

describe('the page of a skill', () => {
  it('shows what it says, its files and its versions', async () => {
    const { container } = open(`/${SKILL_IDS.release}`);
    expect(await screen.findByRole('heading', { level: 1, name: /release-website/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Release the website' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Files' })).getAllByRole('listitem')).toHaveLength(2);
    expect(await screen.findByRole('list', { name: 'Versions' })).toHaveTextContent(/Version 1.*In use/);
    expect(screen.getByRole('button', { name: 'Read the repository again' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('is changed as a new version of the one that was read', async () => {
    const { server, user } = open(`/${SKILL_IDS.commit}`);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const description = screen.getByRole('textbox', { name: 'Description' });
    await user.clear(description);
    await user.type(description, 'Better.');
    await user.click(screen.getByRole('button', { name: 'Save as a new version' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`PUT ${API}/${commit.id}/content`))).toEqual([
        { basedOn: 3, content: { ...commit.content, description: 'Better.' } },
      ]);
    });
    expect(await screen.findByText('Saved as version 4')).toBeInTheDocument();
  });

  it('asks before it is disabled for everybody', async () => {
    const { server, user } = open(`/${SKILL_IDS.commit}`);
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    expect(server.callsTo(`PATCH ${API}/${commit.id}`)).toEqual([]);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disable' }));
    await waitFor(() => {
      expect(bodies(server.callsTo(`PATCH ${API}/${commit.id}`))).toEqual([{ status: 'disabled' }]);
    });
  });

  it('can only be read by those who may not change it, and says when it is gone', async () => {
    const { unmount } = open(`/${SKILL_IDS.commit}`, {
      ...{ role: 'member', skills: [{ ...commit, manageable: false }] },
    });
    expect(await screen.findByText(/Administrators manage it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    unmount();
    const { server } = open(`/${SKILL_IDS.review}`, { skills: [] });
    server.on(`GET ${API}/${SKILL_IDS.review}`, () => apiError(404, 'not_found'));
    expect(await screen.findByText('Skill not found')).toBeInTheDocument();
  });
});

it('helps with names, defaults and files', () => {
  expect(nameFrom('  Data Import (v2)! ')).toBe('data-import-v2');
  expect(nameFrom('x'.repeat(63) + ' y')).toBe('x'.repeat(63));
  const project = release.projectId ?? undefined;
  const all = details.map((skill) => ({ ...skill, onByDefault: true }));
  expect(defaultSkills(all, project)).toEqual([commit.id, release.id, SKILL_IDS.review]);
  expect(defaultSkills(all, undefined)).toEqual([commit.id, SKILL_IDS.review]);
  expect(textOf({ content: btoa('text') })).toBe('text');
  expect(textOf({ content: btoa('\0\xff') })).toBeNull();
});
