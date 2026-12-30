import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@yoke/ui';
import qrcode from 'qrcode-generator';

/** Cells of white around it, which cameras need. */
const MARGIN = 4;

/** One path with a square for every dark cell. */
export function qrPath(text: string): { size: number; path: string } {
  // 0: as large as the text needs.
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (code.isDark(row, column)) path += `M${String(column + MARGIN)} ${String(row + MARGIN)}h1v1h-1z`;
    }
  }
  return { size: count + 2 * MARGIN, path };
}

interface QrDialogProps {
  name: string;
  address: string;
  isPublic: boolean;
  onClose: () => void;
}

/** So that a phone gets there without typing. */
export function QrDialog({ name, address, isPublic, onClose }: QrDialogProps) {
  const { size, path } = qrPath(address);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{name} on your phone</DialogTitle>
          <DialogDescription>
            Point the camera of the phone at the code.
            {!isPublic && ' The phone has to sign in to this installation first.'}
          </DialogDescription>
        </DialogHeader>
        {/* Dark on white in both themes: many cameras read nothing else. */}
        <svg
          role="img"
          aria-label={`QR code of ${address}`}
          viewBox={`0 0 ${String(size)} ${String(size)}`}
          shapeRendering="crispEdges"
          className="mx-auto w-full max-w-64 rounded-md"
        >
          <rect width={size} height={size} fill="#fff" />
          <path d={path} fill="#000" />
        </svg>
        <p className="text-center font-mono text-xs wrap-anywhere">{address}</p>
      </DialogContent>
    </Dialog>
  );
}
