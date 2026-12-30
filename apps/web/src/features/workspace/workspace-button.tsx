import { Button } from '@yoke/ui';
import { FolderTree } from 'lucide-react';
import type { RefObject } from 'react';

interface WorkspaceButtonProps {
  ref: RefObject<HTMLButtonElement | null>;
  panelId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Shows and hides the files, changes, history and outputs. */
export const WorkspaceButton = ({ ref, panelId, open, onOpenChange }: WorkspaceButtonProps) => (
  <Button
    ref={ref}
    variant={open ? 'secondary' : 'ghost'}
    size="sm"
    aria-label="Workspace"
    aria-expanded={open}
    aria-controls={open ? panelId : undefined}
    className="max-lg:px-2 pointer-coarse:min-w-10"
    onClick={() => {
      onOpenChange(!open);
    }}
  >
    <FolderTree aria-hidden />
    <span className="max-lg:hidden">Workspace</span>
  </Button>
);
