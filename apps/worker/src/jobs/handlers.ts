import type { ClaimedJob, TenantScope } from '@yoke/db';
import { rearmBackstop } from '../controller/backstop.ts';
import { handleBootTimeout } from '../controller/boot-timeout.ts';
import type { ControllerDeps } from '../controller/deps.ts';
import { destroyMachine } from '../controller/destroy.ts';
import { dispatchTurn } from '../controller/dispatch.ts';
import { abandonNetworks, updateNetworks } from '../controller/networks.ts';
import { abandonPause, pauseMachine } from '../controller/pause.ts';
import { abandonProvisioning, continueProvisioning } from '../controller/provision.ts';
import { abandonRuntimeStart, startRuntime } from '../controller/runtime-start.ts';
import { deleteSession } from '../controller/session-delete.ts';
import { abandonWake, wakeSession } from '../controller/wake.ts';
import { abandonEvent, deliverEvent } from '../events/deliver.ts';
import { JOB_PAYLOADS, type JobKind, type JobPayload } from './kinds.ts';
import type { JobHandler, JobOutcome } from './runner.ts';

interface Definition<K extends JobKind> {
  run: (deps: ControllerDeps, tenant: TenantScope, payload: JobPayload<K>) => Promise<JobOutcome>;
  maxAttempts: number;
  onGiveUp?: (
    deps: ControllerDeps,
    tenant: TenantScope,
    payload: JobPayload<K>,
    error: string,
  ) => Promise<void>;
}

function bind<K extends JobKind>(
  deps: ControllerDeps,
  kind: K,
  { run, maxAttempts, onGiveUp }: Definition<K>,
): JobHandler {
  const parse = (job: ClaimedJob): JobPayload<K> => JOB_PAYLOADS[kind].parse(job.payload) as JobPayload<K>;
  const tenantOf = ({ organizationId }: ClaimedJob): TenantScope => {
    if (organizationId === null) throw new Error(`${kind} needs an organization`);
    return { organizationId };
  };
  return {
    maxAttempts,
    run: async (job) => run(deps, tenantOf(job), parse(job)),
    ...(onGiveUp && { onGiveUp: async (job, error) => onGiveUp(deps, tenantOf(job), parse(job), error) }),
  };
}

export const createHandlers = (deps: ControllerDeps): Record<JobKind, JobHandler> => ({
  // About two and a half minutes of retries, while a user waits.
  'turn.dispatch': bind(deps, 'turn.dispatch', {
    run: dispatchTurn,
    maxAttempts: 6,
    onGiveUp: abandonProvisioning,
  }),
  'session.wake': bind(deps, 'session.wake', { run: wakeSession, maxAttempts: 6, onGiveUp: abandonWake }),
  'session.delete': bind(deps, 'session.delete', { run: deleteSession, maxAttempts: Infinity }),
  'vm.continue_provision': bind(deps, 'vm.continue_provision', {
    run: continueProvisioning,
    maxAttempts: 6,
    onGiveUp: abandonProvisioning,
  }),
  'vm.start_runtime': bind(deps, 'vm.start_runtime', {
    run: startRuntime,
    maxAttempts: 6,
    onGiveUp: abandonRuntimeStart,
  }),
  'vm.boot_timeout': bind(deps, 'vm.boot_timeout', { run: handleBootTimeout, maxAttempts: Infinity }),
  'vm.rearm_backstop': bind(deps, 'vm.rearm_backstop', { run: rearmBackstop, maxAttempts: Infinity }),
  'vm.pause': bind(deps, 'vm.pause', { run: pauseMachine, maxAttempts: 6, onGiveUp: abandonPause }),
  'vm.networks': bind(deps, 'vm.networks', {
    run: updateNetworks,
    maxAttempts: 3,
    onGiveUp: abandonNetworks,
  }),
  'vm.destroy': bind(deps, 'vm.destroy', { run: destroyMachine, maxAttempts: Infinity }),
  // Counts only failures of the platform. The delivery counts those of the receiver.
  'event.deliver': bind(deps, 'event.deliver', {
    run: deliverEvent,
    maxAttempts: 10,
    onGiveUp: abandonEvent,
  }),
});
