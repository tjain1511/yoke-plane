import { useState } from 'react';
import { FileCard } from './file-card.tsx';
import type { PreviewedFile } from './preview-types.ts';

/** Sound and film, with the player of the browser. It asks for the parts that it needs. */
export function MediaPreview({ file, kind }: { file: PreviewedFile; kind: 'video' | 'audio' }) {
  const [hasFailed, setFailed] = useState(false);
  const { url, path } = file;
  if (url === null) return <FileCard file={file}>This is too large to play here.</FileCard>;
  if (hasFailed) return <FileCard file={file}>This browser cannot play it.</FileCard>;
  const player = {
    ...{ src: url, controls: true, preload: 'metadata' as const, 'aria-label': `Preview of ${path}` },
    onError: () => {
      setFailed(true);
    },
  };
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/50 p-4">
      {kind === 'video' ? (
        <video {...player} playsInline className="max-h-full max-w-full rounded-md bg-black" />
      ) : (
        <audio {...player} className="w-full max-w-lg" />
      )}
    </div>
  );
}
