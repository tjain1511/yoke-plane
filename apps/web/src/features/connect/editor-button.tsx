import { Button } from '@yoke/ui';
import { CodeXml } from 'lucide-react';
import { useMachine } from './machine-context.ts';

/** One click to the editor on this computer. A phone has none, so it is not there on one. */
export function EditorButton() {
  const machine = useMachine();
  if (!machine?.ports.access.data?.ssh.available) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Open in editor"
      className="max-lg:px-2 max-md:hidden pointer-coarse:min-w-11"
      onClick={() => {
        machine.connect({ type: 'editor' });
      }}
    >
      <CodeXml aria-hidden />
      <span className="max-xl:hidden">Open in editor</span>
    </Button>
  );
}
