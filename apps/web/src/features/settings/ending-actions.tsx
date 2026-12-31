import { Button, DangerAction, DangerZone } from '@yoke/ui';
import type { ReactNode } from 'react';

interface Ending {
  /** What happens, and what stays. The dialog says the rest. */
  description: ReactNode;
  onClick: () => void;
}

export interface EndingActionsProps {
  /** With its article, for example "this connector". */
  what: string;
  /** Left out while it is disabled: enabling it is the main action of the page then. */
  disable: Ending | false;
  remove: Ending;
}

/** The end of every page about one thing that can be turned off and deleted. */
export function EndingActions({ what, disable, remove }: EndingActionsProps) {
  return (
    <DangerZone>
      {disable && (
        <DangerAction title={`Disable ${what}`} description={disable.description}>
          <Button variant="outline" onClick={disable.onClick}>
            Disable
          </Button>
        </DangerAction>
      )}
      <DangerAction title={`Delete ${what}`} description={remove.description}>
        <Button variant="outline" className="text-destructive" onClick={remove.onClick}>
          Delete
        </Button>
      </DangerAction>
    </DangerZone>
  );
}
