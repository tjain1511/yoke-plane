import {
  CreateWebhookEndpoint,
  type HarnessKind,
  type SessionRepositoryInput,
  type SignatureScheme,
  type WebhookEndpointView,
  type WebhookMode,
} from '@yoke/contracts';
import { sentence } from '../../lib/format.ts';
import { chosenAccount, poolChoice } from './account-pools.ts';
import { templateProblem } from './payload-template.ts';

/** What is in the fields. Empty text stands for "nothing chosen". */
export interface WebhookValues {
  name: string;
  projectId: string;
  harness: HarnessKind | '';
  /** An account, or a pool, as in `account-pools.ts`. */
  account: string;
  providerProfileId: string;
  /** Null: its sessions start in an empty directory. */
  repository: SessionRepositoryInput | null;
  connectorIds: string[];
  promptTemplate: string;
  mode: WebhookMode;
  conversationKeyPath: string;
  signatureScheme: SignatureScheme;
  /** Empty: the usual one of the scheme. */
  deliveryIdHeader: string;
  storePayloadExcerpt: boolean;
  rateLimitPerMinute: string;
}
export type WebhookField = keyof WebhookValues;
export type WebhookProblems = Partial<Record<WebhookField, string>>;

export const NEW_WEBHOOK: WebhookValues = {
  name: '',
  projectId: '',
  harness: '',
  account: '',
  providerProfileId: '',
  repository: null,
  connectorIds: [],
  promptTemplate: '',
  mode: 'new_session',
  conversationKeyPath: '',
  signatureScheme: 'yoke_v1',
  deliveryIdHeader: '',
  storePayloadExcerpt: false,
  rateLimitPerMinute: '60',
};

export const valuesOf = (webhook: WebhookEndpointView): WebhookValues => ({
  name: webhook.name,
  projectId: webhook.projectId,
  harness: webhook.harness,
  account:
    webhook.harnessAccountPoolId === null
      ? (webhook.harnessAccountId ?? '')
      : poolChoice(webhook.harnessAccountPoolId),
  providerProfileId: webhook.providerProfileId ?? '',
  repository: webhook.repository,
  connectorIds: webhook.connectorIds,
  promptTemplate: webhook.promptTemplate,
  mode: webhook.mode,
  conversationKeyPath: webhook.conversationKeyPath ?? '',
  signatureScheme: webhook.signatureScheme,
  deliveryIdHeader: webhook.deliveryIdHeader,
  storePayloadExcerpt: webhook.storePayloadExcerpt,
  rateLimitPerMinute: String(webhook.rateLimitPerMinute),
});

/** The field that shows a problem of this part of the request. */
export function fieldOf(path: string): WebhookField | null {
  const [name = ''] = path.split('.');
  if (name === 'harnessAccountId' || name === 'harnessAccountPoolId') return 'account';
  return name in NEW_WEBHOOK ? (name as WebhookField) : null;
}

const MESSAGES: Partial<Record<WebhookField, string>> = {
  name: 'Enter a name with at most 120 characters.',
  projectId: 'Choose a project.',
  harness: 'Choose a harness.',
  rateLimitPerMinute: 'Enter a whole number from 1 to 6,000.',
};

export type CheckedWebhook =
  { ok: true; input: CreateWebhookEndpoint } | { ok: false; problems: WebhookProblems };

/** Checks everything that the page can know. The API checks again. */
export function checkWebhook(
  values: WebhookValues,
  { needsAccount }: { needsAccount: boolean },
): CheckedWebhook {
  const { account, providerProfileId, conversationKeyPath, deliveryIdHeader, rateLimitPerMinute, ...rest } =
    values;
  const byKey = values.mode === 'message_to_session_by_key';
  const parsed = CreateWebhookEndpoint.safeParse({
    ...rest,
    ...chosenAccount(account),
    providerProfileId: providerProfileId === '' ? null : providerProfileId,
    conversationKeyPath: byKey ? conversationKeyPath.trim() : null,
    ...(deliveryIdHeader.trim() !== '' && { deliveryIdHeader: deliveryIdHeader.trim() }),
    rateLimitPerMinute: /^\d+$/.test(rateLimitPerMinute.trim()) ? Number(rateLimitPerMinute) : null,
  });
  const problems: WebhookProblems = {};
  for (const { path, message } of parsed.error?.issues ?? []) {
    const field = fieldOf(path.map(String).join('.'));
    if (field) problems[field] ??= MESSAGES[field] ?? sentence(message);
  }
  if (needsAccount && account === '') problems.account = 'Choose an account or a pool.';
  if (values.promptTemplate.trim() === '') problems.promptTemplate = 'Write the message for the agent.';
  const template = templateProblem(values.promptTemplate);
  if (template !== null) problems.promptTemplate = template;
  if (byKey && conversationKeyPath.trim() === '') {
    problems.conversationKeyPath = 'Enter the path of the value, for example issue.number.';
  }
  return parsed.success && Object.keys(problems).length === 0
    ? { ok: true, input: parsed.data }
    : { ok: false, problems };
}
