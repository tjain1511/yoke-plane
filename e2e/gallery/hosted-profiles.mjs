// Steps of `HOSTED_CHECK=experience` for provider profiles at Daytona, through the settings pages, as an
// administrator does it. They use the profiles that they make themselves and no other. The key of Daytona
// comes from hosted-live.sh by name; it is typed into a field that hides it, and no message repeats it.
import assert from 'node:assert/strict';
import { button, done, look, problems } from './real-browser.mjs';

const START = 90_000;
/** Longer than machines are too young to judge, and a round of the cleanup after it. */
const REMOVAL = 600_000;
const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const PROGRAMS = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' };

export function profiles(context, tools) {
  const { page, api, check, eventually, picture, tag, org, undo, kind, harness } = context;
  const { note, ended, lastTurn, adopt, session, openTerminal } = tools;
  const { HOSTED_PROFILE: named, DAYTONA_API_KEY: key, DAYTONA_REGION: region } = process.env;
  const settings = `${new globalThis.URL(page.url()).origin}/o/${org}/settings/providers`;
  const list = () => page.getByRole('list', { name: 'Compute providers' });
  const card = (name) =>
    list()
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name, exact: true }) });
  const all = () => api('GET', '/provider-profiles');
  const find = async (name) => (await all()).items.find((one) => one.name === name);

  /** Playwright repeats what it was to type when it fails. */
  const typeKey = (field) =>
    field.fill(key).catch(() => {
      throw new Error('the key could not be typed');
    });

  /** All steps of the page. With this harness only: as the form suggests it, or the newest release. */
  async function create(name, { latest = false } = {}) {
    assert.ok(key, 'DAYTONA_API_KEY is not set');
    await page.goto(`${settings}/new`);
    await page.getByRole('radio', { name: /^Daytona/ }).click();
    await button(page, 'Continue').click();
    await page.getByRole('textbox', { name: /^Name/ }).fill(name);
    if (region) await page.getByRole('combobox', { name: /^Region/ }).fill(region);
    for (const [other, label] of Object.entries(NAMES)) {
      const version = page.getByRole('textbox', { name: `${label} version` });
      if (other !== kind) await version.fill('');
      else if (latest) {
        await page.getByRole('switch', { name: `Always latest: ${label}` }).click();
        await page.getByText('New releases are not tested with the platform.').waitFor();
        assert.ok(await version.isDisabled(), 'a version can still be typed');
      } else note(`${label} ${await version.inputValue()}, as the form suggests`);
    }
    await look(page, picture(`profile-form${latest ? '-latest' : ''}`));
    await typeKey(page.getByLabel(/^API key/));
    await button(page, 'Create').click();
    await page.waitForURL(/[?&]profile=/);
    // Whatever goes wrong from here on, nothing of a run stays behind. HOSTED_PROFILE is for others to use.
    if (name !== named) {
      undo.push([
        `the profile ${name}`,
        async () => {
          const left = await find(name);
          if (left) await api('DELETE', `/provider-profiles/${left.id}`);
          await gone(name);
        },
      ]);
    }
    await button(page, /^Validate: version 1/).click({ timeout: START });
    await button(page, 'Enable').click({ timeout: START });
    await button(page.getByRole('alertdialog'), 'Enable').click();
    // The last step leads to the page of the profile by itself.
    await page.waitForURL(/\/providers\/[0-9a-f-]{36}$/, { timeout: START });
    await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    await page.getByText('Enabled', { exact: true }).waitFor();
    const made = await find(name);
    assert.equal(made?.disabled, false);
    return made;
  }

  /** Opens the dialog of a profile and confirms it. */
  async function askToDelete({ id, name }) {
    await page.goto(`${settings}/${id}`);
    await button(page, 'Delete').click();
    const dialog = page.getByRole('alertdialog', { name: `Delete ${name}?` });
    await button(dialog, 'Delete').click();
    return dialog;
  }

  /** Until the cleanup at the provider is over too, after which the credentials are gone. */
  async function gone(name) {
    const since = Date.now();
    await eventually(`the end of ${name}`, REMOVAL, async () => {
      const { items, removing } = await all();
      const left = removing.find((one) => one.name === name);
      assert.equal(left?.error ?? null, null);
      return !left && !items.some((one) => one.name === name);
    });
    note(`${name} was gone ${Math.round((Date.now() - since) / 1000)} s later`);
  }

  /** The profile that the other steps of a run use: HOSTED_PROFILE, which must not be there yet. */
  const make = () =>
    check('a provider profile is made, validated and enabled on its pages', async () => {
      assert.equal(await find(named), undefined, `${named} is there already`);
      const { capabilities } = await create(named);
      assert.deepEqual(capabilities.harnesses, [kind]);
    });

  /** The end of `profile-make`. The API refuses it while a machine of the profile is there. */
  const drop = () =>
    check('a provider profile is deleted, with everything of it at its provider', async () => {
      const found = await find(named);
      assert.ok(found, `there is no profile ${named}`);
      const dialog = await askToDelete(found);
      await dialog.waitFor({ state: 'detached' });
      await gone(named);
    });

  const newest = `${named} latest ${tag}`;
  const latest = () =>
    check('a machine gets the newest release of the harness, and a turn works with it', async () => {
      const profile = await create(newest, { latest: true });
      const { versions } = await api('GET', `/provider-profiles/${profile.id}`);
      assert.deepEqual(versions[0].config.harnesses, [{ kind, version: 'latest' }]);
      const { items: accounts } = await api('GET', '/harness-accounts');
      const { items: projects } = await api('GET', '/projects');
      const { id } = await api('POST', '/sessions', {
        ...{ title: `latest ${tag}`, projectId: projects.find(({ slug }) => slug === 'default').id },
        ...{ harness: kind, providerProfileId: profile.id, model: harness.id, reasoningEffort: 'low' },
        harnessAccountId: accounts.find(({ label }) => label === context.account).id,
        ...{ maxLifetimeSeconds: 1_800, idleTimeoutSeconds: 900, firstMessage: 'Reply "ok" only.' },
      });
      adopt(id);
      await ended(await lastTurn(), 'with the newest release');
      await page.goto(`${new globalThis.URL(settings).origin}/o/${org}/sessions/${id}`);
      const { printed, enter, close } = await openTerminal();
      await enter(`clear; echo "cli=$(${PROGRAMS[kind]} --version 2>&1 | head -1)"`);
      const line = printed.getByText(/^cli=.*\d+\.\d+\.\d+/);
      await line.waitFor({ timeout: START });
      note(`on the machine: ${await line.innerText()}`);
      await look(page, picture('profile-latest'));
      await close();
    });

  /** After `profile-latest`, whose session still has a machine. */
  async function remove() {
    await check('a profile that a session uses is not deleted, and the page says why', async () => {
      assert.ok(session(), 'needs the step profile-latest before it');
      const known = problems.length;
      const dialog = await askToDelete(await find(newest));
      const refusal = dialog.getByRole('alert');
      await refusal.waitFor();
      // The browser reports the refusal too.
      problems.push(...problems.splice(known).filter((one) => !/status of 409/.test(one)));
      note(`refused: ${JSON.stringify(await refusal.innerText())}`);
      assert.match(await refusal.innerText(), /still in use \(1 machine not destroyed yet/);
      await look(page, picture('profile-in-use'));
      await button(dialog, 'Cancel').click();
      assert.ok(await find(newest), 'it is gone all the same');
    });
    await check('a profile that nobody used is deleted at once', async () => {
      const spare = `${named} spare ${tag}`;
      const made = await create(spare);
      await page.goto(settings);
      await card(spare).waitFor();
      await (await askToDelete(made)).waitFor({ state: 'detached' });
      await page.waitForURL(settings);
      await list().waitFor();
      await card(spare).waitFor({ state: 'detached' });
      const { items, removing } = await all();
      assert.ok(![...items, ...removing].some(({ name }) => name === spare));
      await look(page, picture('profile-deleted'));
      done('it is in no list any more');
    });
  }

  return { make, drop, latest, remove };
}
