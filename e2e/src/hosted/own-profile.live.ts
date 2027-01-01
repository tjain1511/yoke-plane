import { setTimeout as sleep } from 'node:timers/promises';
import {
  HarnessAccountView,
  page,
  ProviderProfileDetail,
  ProviderProfileList,
  Session,
} from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { ORG } from '../support/conversation.ts';
import { until } from '../support/settings.ts';
import { harness, kind, login, providers, report, required } from './installation.ts';

// A provider profile and a harness account for `HOSTED_CHECK=experience`, so that checks that run at the same
// time do not share any, and their end: HOSTED_DROP=1 leaves nothing behind that has this name.

const NAME = required('HOSTED_PROFILE');
const PROFILES = `${ORG}/provider-profiles`;
const ACCOUNTS = `${ORG}/harness-accounts`;

const enter = () => Browser.signInAs(required('HOSTED_USER'), required('HOSTED_PASSWORD'));
const found = async (person: Browser) => {
  const { items: profiles } = await person.get(PROFILES, ProviderProfileList);
  const { items: accounts } = await person.get(ACCOUNTS, page(HarnessAccountView));
  return {
    profiles: profiles.filter(({ name }) => name === NAME),
    accounts: accounts.filter(({ label }) => label === NAME),
  };
};

it.skipIf(process.env['HOSTED_DROP'] === '1')('makes them', async () => {
  const person = await enter();
  const values = providers[kind]?.();
  if (!values) throw new Error(`unknown provider ${kind}`);
  const { id } = await person.post(PROFILES, ProviderProfileDetail, { kind, name: NAME, ...values });
  const { versions } = await person.post(`${PROFILES}/${id}/validate`, ProviderProfileDetail, {});
  expect(versions[0]?.validation.problems).toEqual([]);
  await person.post(`${PROFILES}/${id}/enable`, ProviderProfileDetail, {});
  await person.post(ACCOUNTS, HarnessAccountView, {
    ...{ harness, mode: 'subscription_stored', scope: 'personal', label: NAME },
    credential: login(),
  });
  report(`made ${NAME}`);
});

it.runIf(process.env['HOSTED_DROP'] === '1')('leaves nothing of them', async () => {
  const person = await enter();
  const { profiles, accounts } = await found(person);
  const { items } = await person.get(`${ORG}/sessions?limit=100`, page(Session));
  const own = items.filter(
    ({ harnessAccountId }) => harnessAccountId !== null && accounts.some(({ id }) => id === harnessAccountId),
  );
  for (const { id } of own) {
    const path = `${ORG}/sessions/${id}`;
    await until('the machine to be destroyed', 280, async () => {
      await sleep(2_000);
      const { status, machine } = await person.get(path, Session);
      if (status === 'open') await person.post(`${path}/end`, Session);
      return machine === null || machine.status === 'destroyed';
    });
    report(`a session has ended and its machine is destroyed`);
  }
  for (const { id } of accounts) {
    report(`the account: ${await person.refusal(`${ACCOUNTS}/${id}`, { method: 'DELETE' })}`);
  }
  for (const { id } of profiles) {
    report(`the profile: ${await person.refusal(`${PROFILES}/${id}`, { method: 'DELETE' })}`);
  }
  await until('both to be gone', 120, async () => {
    await sleep(2_000);
    const left = await found(person);
    return left.profiles.length + left.accounts.length === 0;
  });
  report(`nothing is left of ${NAME}`);
});
