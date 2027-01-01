import type {
  ConnectorDetail,
  HarnessAccountView,
  HarnessView,
  PluginView,
  ProviderProfileDetail,
  SkillDetail,
} from '@yoke/contracts';
import { connectorDetails, listConnectors } from '../demo/demo-connectors.ts';
import { listPlugins } from '../demo/demo-plugins.ts';
import { listSkills } from '../demo/demo-skills.ts';
import {
  ACCOUNT_IDS,
  demoAccountLimits,
  demoRefresh,
  harnessAccounts,
  harnesses,
  listProfiles,
  PROVIDER_REGIONS,
  providerDetails,
} from '../demo/demo-settings.ts';
import { harnessModels } from '../demo/demo-models.ts';
import { gitHost } from '../demo/demo-git.ts';
import { apiError, type FakeServer, page } from './fake-server.ts';

const ORG = '/api/v1/orgs/acme';
export const HARNESSES = `GET ${ORG}/harnesses`;
export const MODELS = `GET ${ORG}/harness-models`;
export const PROFILES = `GET ${ORG}/provider-profiles`;
const REGIONS = `GET ${ORG}/provider-regions`;
export const CONNECTORS = `GET ${ORG}/connectors`;
export const SKILLS = `GET ${ORG}/skills`;
export const PLUGINS = `GET ${ORG}/plugins`;
export const ACCOUNTS = `GET ${ORG}/harness-accounts`;
/** Asks for live limits of the account. */
export const refreshOf = (accountId: string) => `POST ${ORG}/harness-accounts/${accountId}/limits/refresh`;
export const LIMITS = `GET ${ORG}/harness-accounts/limits`;

/** Answers what the settings and the page for a new session read. */
export function answerSettings(
  server: FakeServer,
  {
    profiles = providerDetails(Date.now()),
    accounts = harnessAccounts(Date.now()),
    installed = harnesses(accounts),
    connectors = connectorDetails(Date.now()),
    skills = [],
    plugins = [],
  }: {
    profiles?: ProviderProfileDetail[];
    accounts?: HarnessAccountView[];
    installed?: HarnessView[];
    connectors?: ConnectorDetail[];
    /** None unless a test is about them. */
    skills?: SkillDetail[];
    plugins?: PluginView[];
  } = {},
): FakeServer {
  return server
    .on(HARNESSES, () => page(installed))
    .on(MODELS, () => page(harnessModels()))
    .on(PROFILES, () => Response.json(listProfiles(profiles)))
    .on(REGIONS, () => page(PROVIDER_REGIONS))
    .on(ACCOUNTS, () => page(accounts))
    .on(CONNECTORS, () => Response.json(listConnectors(connectors)))
    .on(SKILLS, () => Response.json(listSkills(skills)))
    .on(PLUGINS, () => Response.json(listPlugins(plugins)))
    .on(LIMITS, () => page(demoAccountLimits(Date.now(), 'me')))
    .on(refreshOf(ACCOUNT_IDS.own), () => {
      const [plan] = demoAccountLimits(Date.now(), 'me');
      return plan ? Response.json(demoRefresh(plan, Date.now())) : apiError(404, 'not_found');
    })
    .on(`GET ${ORG}/harness-account-pools`, () => page([]))
    .on(`GET ${ORG}/secret-bindings`, () => page([]))
    .on(`GET ${ORG}/git/hosts`, () => page([gitHost()]))
    .on(`GET ${ORG}/git/accounts`, () => page([]));
}
