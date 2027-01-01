import { ApiError, type ApiErrorCode, errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';
import { explainExhausted } from '../automation/account-pools.ts';

/** The control of the composer where a refusal can be answered. */
export type ChoiceName =
  'project' | 'repository' | 'agent' | 'provider' | 'connectors' | 'skills' | 'plugins' | 'secrets' | 'mode';

const CHOICE_OF_CODE: Partial<Record<ApiErrorCode, ChoiceName>> = {
  harness_not_enabled: 'agent',
  harness_account_required: 'agent',
  auth_mode_not_allowed: 'agent',
  account_pool_exhausted: 'agent',
  git_account_required: 'repository',
  git_host_failed: 'repository',
  provider_incompatible: 'provider',
  connector_not_allowed: 'connectors',
  model_not_available: 'agent',
  mode_not_available: 'mode',
};

const CHOICE_OF_FIELD: Record<string, ChoiceName> = {
  projectId: 'project',
  repository: 'repository',
  repositories: 'repository',
  harness: 'agent',
  harnessAccountId: 'agent',
  harnessAccountPoolId: 'agent',
  providerProfileId: 'provider',
  model: 'agent',
  reasoningEffort: 'agent',
  permissionMode: 'mode',
  connectorIds: 'connectors',
  skillIds: 'skills',
  pluginIds: 'plugins',
  secretBindingIds: 'secrets',
  leftOutSecretBindingIds: 'secrets',
};

export interface Refusal {
  choice: ChoiceName | null;
  message: string;
  /** Connecting an account may be the answer: one of the harness, or one of the git host. */
  needsAccount: 'harness' | 'git' | null;
}

export function explainRefusal(error: unknown, chosenSecrets: readonly string[]): Refusal {
  const fields = invalidFields(error);
  const message = hasCode(error, 'account_pool_exhausted')
    ? explainExhausted(error)
    : fields.length > 0
      ? fields.map((field) => sentence(field.message)).join(' ')
      : sentence(errorMessage(error));
  return {
    choice: choiceOf(error, fields[0]?.path, chosenSecrets),
    message,
    needsAccount: hasCode(error, 'harness_account_required')
      ? 'harness'
      : hasCode(error, 'git_account_required')
        ? 'git'
        : null,
  };
}

function choiceOf(
  error: unknown,
  field: string | undefined,
  chosenSecrets: readonly string[],
): ChoiceName | null {
  if (!(error instanceof ApiError)) return null;
  // Those of a repository have a name below it, such as `repository.url`.
  if (field !== undefined) return CHOICE_OF_FIELD[field.split('.')[0] ?? ''] ?? null;
  // Two chosen secrets that set the same variable, or one whose source was disabled meanwhile.
  if (error.code === 'conflict' && chosenSecrets.length > 0) return 'secrets';
  // Refused by a setting, which says which one.
  const setting = error.details['setting'];
  if (setting === 'session.permissionMode' || setting === 'tools.builtinEffect') return 'mode';
  if (typeof setting === 'string' && setting.startsWith('model.')) return 'agent';
  if (typeof setting === 'string' && setting.startsWith('git.')) return 'repository';
  return CHOICE_OF_CODE[error.code] ?? null;
}
