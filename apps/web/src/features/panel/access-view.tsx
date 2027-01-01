import type { Session } from '@yoke/contracts';
import { ConnectSection } from '../connect/connect-section.tsx';
import { useMachine } from '../connect/machine-context.ts';
import { PortsSection } from '../ports/ports-section.tsx';
import { WakeAction } from '../machine/wake-action.tsx';
import { MachineNotice } from './machine-notice.tsx';

type MachineStatus = NonNullable<Session['machine']>['status'];

/** The ways into the machine, and who has one open: pages of its ports, and SSH. */
export function AccessView({ machineStatus }: { machineStatus: MachineStatus | null }) {
  const machine = useMachine();
  const access = machine?.ports.access.data;
  const isAsleep = [access?.page.refusal, access?.ssh.refusal].includes('machine_not_running');
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {machine ? (
        <>
          {isAsleep && (
            <MachineNotice
              title={machineStatus === 'paused' ? 'The machine is paused' : 'The machine is not running'}
              action={<WakeAction />}
            >
              Ports and SSH need it. A message turns it on, too.
            </MachineNotice>
          )}
          <PortsSection ports={machine.ports} />
          <ConnectSection />
        </>
      ) : (
        <p className="p-4 text-sm text-muted-foreground">Only members can reach the machine of a session.</p>
      )}
    </div>
  );
}
