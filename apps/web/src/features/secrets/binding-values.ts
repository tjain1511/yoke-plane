import {
  CreateSecretBinding,
  type SecretBindingMode,
  type SecretDelivery,
  type SecretSourceKind,
  type SecretSourceView,
  SessionVariable,
} from '@yoke/contracts';
import { sentence } from '../../lib/format.ts';
import { AWS_KEYS, givesAwsKeys } from './secrets.ts';

/** One variable, and the field of the source that fills it. */
export interface VariableRow {
  id: number;
  variable: string;
  field: string;
}
export interface BindingValues {
  sourceId: string;
  /** Empty for every project. */
  projectId: string;
  mode: SecretBindingMode;
  delivery: SecretDelivery['type'];
  /** Only for a private network. */
  required: boolean;
  rows: VariableRow[];
}

/** What is usual for a kind, so that most people only confirm it. */
export function rowsFor(kind: SecretSourceKind): VariableRow[] {
  if (givesAwsKeys(kind)) return AWS_KEYS.map((name, id) => ({ id, variable: name, field: name }));
  return [{ id: 0, variable: '', field: kind === 'static' ? 'value' : '' }];
}

export const newBinding = (source: SecretSourceView | undefined): BindingValues => ({
  sourceId: source?.id ?? '',
  projectId: source?.projectId ?? '',
  mode: 'always',
  // Such a Vault gives nothing else.
  delivery:
    source?.config.kind === 'vpn_wireguard'
      ? 'private_network'
      : source?.config.kind === 'vault' && source.config.engine === 'none'
        ? 'vault_token'
        : 'environment',
  required: false,
  rows: rowsFor(source?.config.kind ?? 'static'),
});

export interface RowProblem {
  variable?: string;
  field?: string;
}
export interface BindingProblems {
  sourceId?: string;
  rows: Record<number, RowProblem>;
}

export type CheckedBinding =
  { ok: true; input: CreateSecretBinding } | { ok: false; problems: BindingProblems };

/** Checks everything that the page can know, a name that the platform uses itself included. */
export function checkBinding({
  sourceId,
  projectId,
  mode,
  delivery,
  required,
  rows,
}: BindingValues): CheckedBinding {
  const problems: BindingProblems = { rows: {} };
  if (sourceId === '') problems.sourceId = 'Choose a source.';
  const seen = new Set<string>();
  for (const row of delivery === 'environment' ? rows : []) {
    const name = row.variable.trim();
    const problem: RowProblem = {};
    const parsed = SessionVariable.safeParse(name);
    if (name === '') problem.variable = 'Enter the name of a variable.';
    else if (!parsed.success) problem.variable = sentence(parsed.error.issues[0]?.message ?? 'not valid');
    else if (seen.has(name)) problem.variable = 'This variable is in the list twice.';
    if (row.field.trim() === '') problem.field = 'Enter the field of the secret.';
    seen.add(name);
    if (problem.variable !== undefined || problem.field !== undefined) problems.rows[row.id] = problem;
  }
  if (problems.sourceId !== undefined || Object.keys(problems.rows).length > 0) {
    return { ok: false, problems };
  }
  return {
    ok: true,
    input: CreateSecretBinding.parse({
      sourceId,
      ...(projectId !== '' && { projectId }),
      mode,
      delivery:
        delivery !== 'environment'
          ? { type: delivery, ...(delivery === 'private_network' && { required }) }
          : {
              type: delivery,
              variables: Object.fromEntries(
                rows.map(({ variable, field }) => [variable.trim(), field.trim()]),
              ),
            },
    }),
  };
}

/** The row that an answer of the API is about, by the variable it names. */
export function rowOf(rows: readonly VariableRow[], message: string): VariableRow | undefined {
  const words = new Set(message.match(/[A-Za-z_][A-Za-z0-9_]*/g));
  return rows.find(({ variable }) => variable.trim() !== '' && words.has(variable.trim()));
}
