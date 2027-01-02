export class UnknownComputeAdapterError extends Error {
  override readonly name = 'UnknownComputeAdapterError';
  readonly kind: string;
  constructor(kind: string) {
    super(`no compute adapter is registered for "${kind}"`);
    this.kind = kind;
  }
}

/** The adapter may not be used in this environment. */
export class ComputeNotAllowedError extends Error {
  override readonly name = 'ComputeNotAllowedError';
  /** Each thing that has to change first. */
  readonly problems: readonly string[];
  constructor(...problems: string[]) {
    super(problems.join(' '));
    this.problems = problems;
  }
}

export class MachineNotFoundError extends Error {
  override readonly name = 'MachineNotFoundError';
  constructor(ref: { machineKey: string }) {
    super(`machine ${ref.machineKey} does not exist`);
  }
}

/** The machine exists but has no live runtime process to act on. */
export class MachineNotRunningError extends Error {
  override readonly name = 'MachineNotRunningError';
  /** `state`: what the provider calls the state that it is in. */
  constructor(ref: { machineKey: string }, state?: string) {
    super(`machine ${ref.machineKey} is not running${state === undefined ? '' : `: it is ${state}`}`);
  }
}

/** The provider did not answer in time. The operation may or may not have taken effect. */
export class ComputeTimeoutError extends Error {
  override readonly name = 'ComputeTimeoutError';
}

/** The provider refused the operation. It had no effect. */
export class ComputeRejectedError extends Error {
  override readonly name = 'ComputeRejectedError';
}

/** The account or its plan does not allow this machine. `said`: the provider's words, which name the limit. */
export const beyondLimit = (provider: string, said: string): ComputeRejectedError =>
  new ComputeRejectedError(
    `The account at ${provider} does not allow this machine: ${said.replace(/\.$/, '')}. ` +
      'An administrator can choose a smaller size on the page of the provider, or raise the limit of the account.',
  );

/** The provider has no such operation. `capabilities` says so beforehand. */
export class ComputeUnsupportedError extends Error {
  override readonly name = 'ComputeUnsupportedError';
}

const COMPUTE_ERRORS = [
  UnknownComputeAdapterError,
  ComputeNotAllowedError,
  MachineNotFoundError,
  MachineNotRunningError,
  ComputeTimeoutError,
  ComputeRejectedError,
  ComputeUnsupportedError,
];

/** Whether an error is one of the above, whose messages are written for people. */
export const isComputeError = (error: unknown): error is Error =>
  COMPUTE_ERRORS.some((known) => error instanceof known);
