import type { Attachment } from '@yoke/contracts';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@yoke/ui';
import { ImageOff } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '../../lib/format.ts';

export interface SentImagesProps {
  images: readonly Attachment[];
  /** Where the page gets the picture from. */
  srcOf: (attachmentId: string) => string | undefined;
}

/** The images of a message, small, in the size they will have before they are loaded. */
export function SentImages({ images, srcOf }: SentImagesProps) {
  return (
    <ul aria-label="Images" className="flex max-w-[85%] flex-wrap justify-end gap-2">
      {images.map((image) => (
        <li key={image.id} className="max-w-full">
          <SentImage image={image} src={srcOf(image.id)} />
        </li>
      ))}
    </ul>
  );
}

function SentImage({ image, src }: { image: Attachment; src: string | undefined }) {
  const { name, width, height, bytes } = image;
  /** The address that gave no picture. Another one may. */
  const [broken, setBroken] = useState<string | null>(null);
  if (src === undefined || broken === src) {
    return (
      <span className="flex h-32 max-w-60 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-muted px-4 text-xs text-muted-foreground">
        <ImageOff aria-hidden className="size-5" />
        <span className="max-w-full truncate">{name}</span>
        The image could not be loaded.
      </span>
    );
  }
  return (
    <Dialog>
      <DialogTrigger
        aria-label={`Enlarge ${name}`}
        className="block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-border bg-muted"
      >
        <img
          src={src}
          alt={name}
          decoding="async"
          className="h-32 max-w-60 min-w-16 object-cover"
          style={{ aspectRatio: `${String(width)} / ${String(height)}` }}
          onError={() => {
            setBroken(src);
          }}
        />
      </DialogTrigger>
      <DialogContent className="sm:w-fit sm:max-w-[min(72rem,calc(100%-2rem))]">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{name}</DialogTitle>
          <DialogDescription>
            {width} × {height} pixels, {formatBytes(bytes)}
          </DialogDescription>
        </DialogHeader>
        <img src={src} alt={name} className="mx-auto max-h-[68dvh] max-w-full rounded-md object-contain" />
      </DialogContent>
    </Dialog>
  );
}
