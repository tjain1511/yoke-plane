import type { Artifact } from '@yoke/contracts';
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  buttonVariants,
  cn,
  IconButton,
  RelativeTime,
} from '@yoke/ui';
import { ArrowLeft, Download, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useDeleteArtifact, useText } from '../../api/workspace-queries.ts';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import { WrapToggle } from './controls.tsx';
import { FileContent } from './file-content.tsx';
import { Failed, LoadingRows, Quiet, Toolbar } from './parts.tsx';
import { nameOf } from './paths.ts';
import { FileCard } from './previews/file-card.tsx';
import { previewOf } from './previews/kinds.ts';
import { PreviewActions } from './previews/preview-actions.tsx';
import type { PreviewedFile } from './previews/preview-types.ts';
import { useWorkspaceContext } from './workspace-context.ts';
import { workspaceError } from './workspace-texts.ts';

/** One file that the control plane keeps. */
export function ArtifactView({ id, artifact }: { id: string; artifact: Artifact | undefined }) {
  const { go, place } = useWorkspaceContext();
  const back = (
    <IconButton
      label="Back to the outputs"
      className="-ml-1 size-7"
      onClick={() => {
        go({ view: 'outputs' });
      }}
    >
      <ArrowLeft aria-hidden />
    </IconButton>
  );
  if (!artifact) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Toolbar label="Artifact">{back}</Toolbar>
        <Quiet>This artifact is not kept any more.</Quiet>
      </div>
    );
  }
  return <Kept key={`${id} ${String(place.line)}`} artifact={artifact} back={back} />;
}

function Kept({ artifact, back }: { artifact: Artifact; back: ReactNode }) {
  const { org, session, access, outputs, preferences, place } = useWorkspaceContext();
  const { line = null } = place;
  const { workspaceUrls } = useServices();
  const { title, path, fileKind, bytes, updatedAt } = artifact;
  const [source, setSource] = useState(line !== null);
  const [deleting, setDeleting] = useState(false);
  const url = workspaceUrls.artifact(org, session.id, artifact, { download: false });
  const isText = fileKind === 'text' || fileKind === 'markdown';
  const tooLong = isText && bytes > outputs.files.viewBytes;
  const text = useText(isText && !tooLong ? url : null);
  const downloadUrl = workspaceUrls.artifact(org, session.id, artifact, { download: true });
  const file: PreviewedFile = {
    ...{ path, kind: fileKind, mediaType: artifact.mediaType, bytes, text: text.data ?? null },
    ...{ complete: true, url, downloadUrl, version: artifact.sha256 },
    target: { kind: 'artifact', artifactId: artifact.id },
  };
  // A page comes from its own address, however long it is.
  const isPage = previewOf(file, null) === 'page' && outputs.previews.hasAddress && !source;
  const needsText = isText && !isPage;
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Toolbar label="Artifact">
        {back}
        <h3 className="grid min-w-0 flex-1 basis-40">
          <span className="truncate text-sm font-medium">{title}</span>
          <span className="truncate text-xs text-muted-foreground">
            {path} · {formatBytes(bytes)} · <RelativeTime value={updatedAt} />
          </span>
        </h3>
        <div className="flex flex-wrap items-center gap-0.5">
          {!(tooLong && needsText) && (
            <PreviewActions file={file} source={source} onSourceChange={setSource}>
              <FileContent file={file} source={source} wrap={preferences.wrap} />
            </PreviewActions>
          )}
          {isText && !tooLong && <WrapToggle />}
          <a
            href={downloadUrl}
            download={nameOf(path)}
            aria-label="Download"
            title="Download"
            className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-7')}
          >
            <Download aria-hidden />
          </a>
          {access === 'write' && (
            <IconButton
              label="Delete"
              className="size-7"
              onClick={() => {
                setDeleting(true);
              }}
            >
              <Trash2 aria-hidden />
            </IconButton>
          )}
        </div>
      </Toolbar>
      {tooLong && needsText ? (
        <FileCard file={file}>This is too long to show here. Download it to read it.</FileCard>
      ) : needsText && text.isError ? (
        <Failed title="The artifact could not be loaded" query={text} />
      ) : needsText && text.data === undefined ? (
        <LoadingRows label="Loading the artifact" rows={12} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-background">
          <FileContent file={file} source={source} wrap={preferences.wrap} line={line} />
        </div>
      )}
      {deleting && (
        <DeleteDialog
          artifact={artifact}
          onClose={() => {
            setDeleting(false);
          }}
        />
      )}
    </section>
  );
}

function DeleteDialog({ artifact: { id, title }, onClose }: { artifact: Artifact; onClose: () => void }) {
  const { org, session, go } = useWorkspaceContext();
  const remove = useDeleteArtifact(org, session.id);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this artifact?</AlertDialogTitle>
          <AlertDialogDescription>
            The copy of “{title}” is deleted for good. A file on the machine stays where it is.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <Alert variant="destructive" title="The artifact was not deleted">
            {workspaceError(remove.error)}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            loading={remove.isPending}
            onClick={(event) => {
              event.preventDefault();
              remove.mutate(id, {
                onSuccess: () => {
                  onClose();
                  go({ view: 'outputs' }, { replace: true });
                },
              });
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
