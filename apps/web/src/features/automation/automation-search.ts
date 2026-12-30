import { TokenKind } from '@yoke/contracts';
import { z } from 'zod';

export const NewTokenSearch = z.object({
  /** Whose token it is going to be. Without it, the person's own. */
  kind: TokenKind.optional().catch(undefined),
});
