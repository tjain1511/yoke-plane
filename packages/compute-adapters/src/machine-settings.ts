import { HarnessVersion } from '@yoke/contracts';
import { z } from 'zod';

const Version = z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/, 'must be an exact version');
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'must be a SHA-256 checksum');

/** Harness CLIs that npm installs at a pinned version. */
export const HARNESS_PACKAGES = {
  'claude-code': '@anthropic-ai/claude-code',
  codex: '@openai/codex',
} as const;

/**
 * Antigravity is one program, not a package. Google's installer always takes the newest, but what it
 * downloads has a permanent address with the version and a build number, and a checksum. Taken from
 * `<manifests>/linux_{amd64,arm64}.json` (ADR 0032). The versions that were tried with the adapter.
 */
export const ANTIGRAVITY_RELEASES: Record<string, { build: string; sha512: { x64: string; arm64: string } }> =
  {
    '1.6.6': {
      build: '5246849309868032',
      sha512: {
        x64: 'c094bc26f28e5fe1808ad9dc68362cb1e3d3baa02ddbc7431da85aee76a240887556cb34f412810cc953851b32e5cb9667013795d574b1bcfbb637c89f49c96a',
        arm64:
          'cadbc20a94043e7fd7d0c5441bdb98f8545171e8f9aa4f6cd68656278e12d6a9b1853928e26e334133bd6f0ecf25aaa74622f2f76960ee92f308c342e648e900',
      },
    },
  };
/** Where Google's installer finds the newest version, its address and its checksum. */
export const ANTIGRAVITY_MANIFESTS =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';
export const ANTIGRAVITY_DOWNLOADS = 'https://storage.googleapis.com/antigravity-public/antigravity-cli';

/** What the bootstrap installs, the same on every provider with real machines. */
export const MACHINE_SETTINGS = {
  /** The Node.js that runs the runtime. */
  node: z
    .strictObject({
      version: Version,
      /** Holds `v<version>/node-v<version>-linux-<arch>.tar.gz`. */
      downloadUrl: z.url({ protocol: /^https$/ }).default('https://nodejs.org/dist'),
      sha256: z.strictObject({ x64: Sha256, arm64: Sha256 }),
    })
    .default({
      version: '22.24.0',
      downloadUrl: 'https://nodejs.org/dist',
      sha256: {
        x64: '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463',
        arm64: 'c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85',
      },
    }),
  /** Installed on every new machine, which adds to its start time. An image can have them already. */
  harnesses: z
    .array(z.strictObject({ kind: z.enum(['claude-code', 'codex', 'antigravity']), version: HarnessVersion }))
    .default([]),
  /**
   * The desktop (ADR 0040). `on_demand`: installed and started when somebody opens it for the first time.
   * `always`: with the machine, beside the first turn. `off`: machines have none.
   */
  desktop: z.enum(['on_demand', 'always', 'off']).default('on_demand'),
};
export type MachineSettings = z.output<z.ZodObject<typeof MACHINE_SETTINGS>>;
