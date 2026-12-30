/** Settings of an adapter that runs a vendor CLI. The defaults are right for a session machine. */
export interface CliHarnessOptions {
  /** The program and leading arguments to run instead of the vendor's binary. For tests. */
  command?: readonly [string, ...string[]];
  /** Where PATH is taken from. Nothing else is read from it. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** How long an interrupted CLI may take to confirm. */
  interruptGraceMs?: number;
  /** How long the CLI may take to exit once its turn is over, before SIGTERM. */
  exitGraceMs?: number;
  /** How long it may take after SIGTERM, before SIGKILL. */
  killGraceMs?: number;
  /** How long the main agent may take to go on about something in the background that ended. */
  followUpMs?: number;
  /** The least time between two reports of the output of a command in the background. */
  outputMs?: number;
}
