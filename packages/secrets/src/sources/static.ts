import type { SecretSource } from './source.ts';

/** A value that somebody typed in. It changes when they change it. */
export const createStaticSource = ({ value }: { value: string }): SecretSource => ({
  resolve: () => Promise.resolve({ values: { value }, expiresAt: null }),
  check: () => Promise.resolve(),
});
