import type { FileKind } from '@yoke/contracts';
import { Skeleton } from '@yoke/ui';
import { useCallback, useState } from 'react';
import { useBlob } from '../../api/workspace-queries.ts';
import { Markdown } from '../chat/markdown.tsx';
import { CodeView } from './code-view.tsx';
import { TextFolderContext } from './open-workspace.ts';
import { Failed, Quiet } from './parts.tsx';
import { directoryOf } from './paths.ts';

interface FileContentProps {
  path: string;
  kind: FileKind;
  /** Null for what is not text. */
  text: string | null;
  /** Where the browser gets the file from. */
  url: string;
  /** Text as it is written, also when there is a nicer way to show it. */
  source: boolean;
  wrap: boolean;
  /** Where to begin to read. */
  line?: number | null;
}

/** Pictures in it are too large for any screen, so they are made to fit. */
const PICTURE_BY_NAME = /\.svg$/i;
/** Whether there is a way to show it besides its text. */
export const hasPreview = (kind: FileKind, path: string) => kind === 'markdown' || PICTURE_BY_NAME.test(path);

/** What is in a file, as people read it. */
export function FileContent({ path, kind, text, url, source, wrap, line = null }: FileContentProps) {
  if (kind === 'binary')
    return <Quiet>This is a binary file. Download it to open it on your computer.</Quiet>;
  if (kind === 'image') return <Picture path={path} url={url} />;
  if (kind === 'pdf') return <Pages path={path} url={url} />;
  if (text === null) return null;
  if (text === '') return <Quiet>This file is empty.</Quiet>;
  if (!source && kind === 'markdown') {
    return (
      <div
        role="group"
        aria-label={`Preview of ${path}`}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:-outline-offset-2"
      >
        <div className="mx-auto grid max-w-3xl gap-3 p-6 text-sm leading-relaxed wrap-anywhere max-md:p-4">
          <TextFolderContext value={directoryOf(path)}>
            <Markdown text={text} />
          </TextFolderContext>
        </div>
      </div>
    );
  }
  if (!source && PICTURE_BY_NAME.test(path)) {
    // As an image, a drawing can neither run anything nor load anything.
    return <Picture path={path} url={`data:image/svg+xml,${encodeURIComponent(text)}`} />;
  }
  return <CodeView path={path} text={text} wrap={wrap} line={line} />;
}

function Picture({ path, url }: { path: string; url: string }) {
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  if (state === 'failed') return <Quiet>The picture could not be shown.</Quiet>;
  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/50 p-4">
      {state === 'loading' && <Skeleton className="absolute inset-4 size-auto" />}
      <img
        src={url}
        alt={path}
        className="relative max-h-full max-w-full object-contain"
        onLoad={() => {
          setState('shown');
        }}
        onError={() => {
          setState('failed');
        }}
      />
    </div>
  );
}

/** The browser has a viewer for it. The type is set here, whatever the file claims to be. */
function Pages({ path, url }: { path: string; url: string }) {
  const file = useBlob(url);
  const { data } = file;
  const show = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (!frame || !data) return;
      const address = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
      frame.src = address;
      return () => {
        URL.revokeObjectURL(address);
      };
    },
    [data],
  );
  if (file.isError) return <Failed title="The document could not be loaded" query={file} />;
  if (!data) {
    return (
      <div role="status" className="flex min-h-0 flex-1 p-4">
        <span className="sr-only">Loading the document</span>
        <Skeleton className="size-full" />
      </div>
    );
  }
  return <iframe ref={show} title={path} className="min-h-0 w-full flex-1 bg-muted" />;
}
