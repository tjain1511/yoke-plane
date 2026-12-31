import { z } from 'zod';

/**
 * What HTML that is shown may load from elsewhere (ADR 0048). `closed`: nothing. `media`: pictures, sound,
 * fonts and styles from any https address, and scripts from a few public libraries of packages. `open`:
 * also requests to any https address.
 */
export const PreviewNetwork = z.enum(['open', 'media', 'closed']);
export type PreviewNetwork = z.infer<typeof PreviewNetwork>;
