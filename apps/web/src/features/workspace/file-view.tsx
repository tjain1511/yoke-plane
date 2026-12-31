import { Button, buttonVariants, cn, CopyButton, IconButton, RelativeTime } from '@yoke/ui';
import { ArrowLeft, AtSign, Download, History, Route, SquareTerminal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { bytesOf, useFile, useWorkspace } from '../../api/workspace-queries.ts';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { WrapToggle } from './controls.tsx';
import { FileContent } from './file-content.tsx';
import { Failed, LoadingRows, Toolbar } from './parts.tsx';
import { directoryOf, nameOf } from './paths.ts';
import { beginsWithSource } from './previews/kinds.ts';
import { PreviewActions } from './previews/preview-actions.tsx';
import type { PreviewedFile } from './previews/preview-types.ts';
import { useWorkspaceContext } from './workspace-context.ts';

interface FileViewProps {
  /** From the workspace on. */
  path: string;
  /** As it was then. Null: as it is now. */
  commit: string | null;
  /** Where to begin to read. Null: at the top. */
  line: number | null;
  onBack: () => void;
}

/** One file, to read. */
export function FileView({ path, commit, line, onBack }: FileViewProps) {
  const { org, session, outputs, preferences, go, mention, openTerminal } = useWorkspaceContext();
  const { workspaceUrls } = useServices();
  const { viewBytes, downloadBytes } = outputs.files;
  const file = useFile(org, session.id, { path, commit }, viewBytes);
  const [source, setSource] = useState(line !== null || beginsWithSource(path));
  const pages = file.data?.pages;
  const first = pages?.[0];
  const kind = first?.fileKind;
  const isText = kind === 'text' || kind === 'markdown';
  const text = useMemo(() => {
    if (!pages || !isText) return null;
    const decoder = new TextDecoder();
    return pages.map(({ data }) => decoder.decode(bytesOf(data), { stream: true })).join('');
  }, [pages, isText]);
  const loaded = pages?.reduce((sum, { data }) => sum + bytesOf(data).length, 0) ?? 0;
  const place = first?.repository ?? null;
  const url = (download: boolean) =>
    first && first.bytes <= downloadBytes
      ? workspaceUrls.file(org, session.id, { path, commit: commit ?? undefined, download })
      : null;
  const downloadUrl = url(true);
  const previewed: PreviewedFile | null = first
    ? {
        ...{ path, kind: first.fileKind, mediaType: first.mediaType, bytes: first.bytes, text },
        ...{ complete: loaded >= first.bytes, url: url(false), downloadUrl },
        ...{ target: { kind: 'file', path, commit }, version: null },
      }
    : null;

  return (
    <section aria-label={path} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Toolbar label="File">
        <IconButton label="Back to the files" className="-ml-1 size-7 @3xl:hidden" onClick={onBack}>
          <ArrowLeft aria-hidden />
        </IconButton>
        <h3 className="flex min-w-0 flex-1 basis-40 items-center text-sm" title={path}>
          <span className="min-w-0 truncate text-muted-foreground">
            {directoryOf(path) !== '' && `${directoryOf(path)}/`}
          </span>
          <span className="max-w-full shrink-0 truncate font-medium">{nameOf(path)}</span>
        </h3>
        <div className="flex flex-wrap items-center gap-0.5">
          {previewed && (
            <PreviewActions file={previewed} source={source} onSourceChange={setSource}>
              <FileContent file={previewed} source={source} wrap={preferences.wrap} />
            </PreviewActions>
          )}
          {isText && <WrapToggle />}
          {text !== null && <CopyButton value={text} label="Copy the text" says />}
          <CopyButton value={path} label="Copy the path" icon={Route} says />
          {downloadUrl !== null && (
            <a
              href={downloadUrl}
              download={nameOf(path)}
              aria-label="Download"
              title="Download"
              className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-7')}
            >
              <Download aria-hidden />
            </a>
          )}
          {place && (
            <IconButton
              label="History of this file"
              className="size-7"
              onClick={() => {
                go({ view: 'history', repository: place.path, path: place.file });
              }}
            >
              <History aria-hidden />
            </IconButton>
          )}
          {mention && (
            <IconButton
              label="Mention in the message"
              className="size-7"
              onClick={() => {
                mention(path);
              }}
            >
              <AtSign aria-hidden />
            </IconButton>
          )}
          {openTerminal && (
            <IconButton
              label="Open the terminal here"
              className="size-7"
              onClick={() => {
                // From the top, because a terminal that is open can be anywhere.
                const { directory } = outputs.overview ?? {};
                openTerminal([...(directory === undefined ? [] : [directory]), directoryOf(path)].join('/'));
              }}
            >
              <SquareTerminal aria-hidden />
            </IconButton>
          )}
        </div>
      </Toolbar>
      {commit !== null && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-1.5 text-xs">
          <span>
            As it was in <code className="font-mono">{commit.slice(0, 8)}</code>
          </span>
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0 text-xs"
            onClick={() => {
              go({ view: 'files', path });
            }}
          >
            Show it as it is now
          </Button>
        </p>
      )}
      {commit === null && place && <LastChange repository={place.path} file={place.file} />}
      {!previewed || !first ? (
        file.isError ? (
          <Failed title="The file could not be shown" query={file} />
        ) : (
          <LoadingRows label="Reading the file" rows={12} />
        )
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-background">
          <FileContent key={path} file={previewed} source={source} wrap={preferences.wrap} line={line} />
          {isText && loaded < first.bytes && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border bg-muted px-3 py-2 text-xs">
              <span>
                The first {formatBytes(loaded)} of {formatBytes(first.bytes)}.
                {!file.hasNextPage && ' Download it to read the rest.'}
              </span>
              {file.hasNextPage && (
                <Button
                  size="sm"
                  variant="outline"
                  loading={file.isFetchingNextPage}
                  onClick={() => void file.fetchNextPage()}
                >
                  Read more
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Which commit is to blame for how the file is now. */
function LastChange({ repository, file }: { repository: string; file: string }) {
  const { org, session, go } = useWorkspaceContext();
  const log = useWorkspace(org, session.id, { kind: 'log', repository, path: file, limit: 1 });
  const last = log.data?.commits[0];
  // Extra, so without it there is just nothing.
  if (!last) return null;
  return (
    <p className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
      <span className="shrink-0">Last changed in</span>
      <button
        type="button"
        className="touch-target relative min-w-0 truncate rounded-sm text-foreground underline-offset-4 hover:underline"
        onClick={() => {
          go({ view: 'history', repository, commit: last.commit });
        }}
      >
        {last.subject}
      </button>
      <span className="shrink-0">
        <RelativeTime value={last.at} />
      </span>
    </p>
  );
}
