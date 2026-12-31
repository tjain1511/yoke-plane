import type { ComputeAdapter } from '@yoke/compute-adapters';
import type { Db } from '@yoke/db';
import type { Clock } from '@yoke/domain';
import type { Keyring, SecretStore } from '@yoke/secrets';
import type { Logger } from 'pino';
import type { EventSender } from '../events/send.ts';
import type { CredentialResolver } from './credentials.ts';

export interface ControllerSettings {
  /** The api's address as seen from a session machine. */
  controlPlaneUrl: string;
  runtimeVersion: string;
  bootTimeoutSeconds: number;
  /** How long the runtime of a running machine may be silent before the machine is given up. */
  runtimeSilenceSeconds: number;
  /** How long provisioning may stand still, or an unknown machine exist, before the reconciler acts. */
  reconcileGraceSeconds: number;
  cleanupAlertSeconds: number;
  /** Whether a provider that does not isolate machines may be used. Development only. */
  allowProcessIsolation: boolean;
}

export interface ControllerDeps {
  db: Db;
  clock: Clock;
  log: Logger;
  /** Throws when the kind has no adapter or may not be used here. */
  adapterFor: (kind: string) => ComputeAdapter;
  /** When this worker started. After an outage, runtimes need time to connect again. */
  startedAt: Date;
  credentials: CredentialResolver;
  secrets: SecretStore;
  /** The tokens that new runtimes connect with are derived from these keys. */
  keyring: Keyring;
  sendEvent: EventSender;
  settings: ControllerSettings;
}

export const secondsAfter = (date: Date, seconds: number): Date => new Date(date.getTime() + seconds * 1000);
export const secondsBetween = (from: Date, to: Date): number => (to.getTime() - from.getTime()) / 1000;
