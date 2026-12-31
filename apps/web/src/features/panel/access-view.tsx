import { ConnectSection } from '../connect/connect-section.tsx';
import { useMachine } from '../connect/machine-context.ts';
import { PortsSection } from '../ports/ports-section.tsx';

/** The ways into the machine, and who has one open: pages of its ports, and SSH. */
export function AccessView() {
  const machine = useMachine();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {machine ? (
        <>
          <PortsSection ports={machine.ports} />
          <ConnectSection />
        </>
      ) : (
        <p className="p-4 text-sm text-muted-foreground">Only members can reach the machine of a session.</p>
      )}
    </div>
  );
}
