import { z } from 'zod';
import { ComputeKind, Id, Timestamp } from './common.ts';

/** What can be told about a stored credential. The credential itself never leaves the server. */
export const CredentialView = z.object({
  /** First 8 hex digits of the SHA-256 of the stored value, to tell two apart. */
  fingerprint: z.string(),
  /** Starts at 1 and grows with every rotation. */
  version: z.number().int().positive(),
  createdAt: Timestamp,
  rotatedAt: Timestamp.nullable(),
  lastUsedAt: Timestamp.nullable(),
});
export type CredentialView = z.infer<typeof CredentialView>;

/**
 * - `draft`: never checked. `valid`: passed the last check. `invalid`: failed it, see `problems`.
 */
export const ProfileValidation = z.object({
  state: z.enum(['draft', 'valid', 'invalid']),
  checkedAt: Timestamp.nullable(),
  /** In the provider's own words. */
  problems: z.array(z.string()),
});
export type ProfileValidation = z.infer<typeof ProfileValidation>;

/** From `min`, which is always there, to `max`, the most that it can become. Without either: nobody knows. */
const SizeRange = z.object({ min: z.number().positive().optional(), max: z.number().positive().optional() });
export type SizeRange = z.infer<typeof SizeRange>;

/**
 * What the configuration of a profile says about the machines it makes. Only what is certain: what the
 * provider decides is left out.
 */
export const MachineOutline = z.object({
  region: z.string().optional(),
  /** The provider's name for a size. */
  instanceType: z.string().optional(),
  vcpus: SizeRange.optional(),
  memoryMib: SizeRange.optional(),
  diskMib: SizeRange.optional(),
});
export type MachineOutline = z.infer<typeof MachineOutline>;

/** A connected compute provider at the version that new sessions get, without its configuration. */
export const ProviderProfileView = z.object({
  id: Id,
  kind: ComputeKind,
  name: z.string(),
  /** For whoever chooses a provider: what it is good for. Plain text. */
  note: z.string().nullable(),
  machine: MachineOutline,
  version: z.number().int().positive(),
  /** Null when every project may use it. */
  projectId: Id.nullable(),
  /** True for new profiles too, until a version is enabled. */
  disabled: z.boolean(),
  capabilities: z.record(z.string(), z.unknown()),
  validation: ProfileValidation,
  /** Null when the provider needs none, or none is stored. */
  credential: CredentialView.nullable(),
  /**
   * Whether earlier versions ever got a newer credential. If that was of another account at the provider,
   * machines left in the old account cannot be found when the profile is deleted.
   */
  credentialsReplaced: z.boolean(),
});
export type ProviderProfileView = z.infer<typeof ProviderProfileView>;

/** A deleted profile whose provider is still being cleaned up. Its credentials are needed until then. */
export const RemovingProfile = ProviderProfileView.pick({
  id: true,
  kind: true,
  name: true,
  credentialsReplaced: true,
}).extend({
  /** Why the cleanup cannot finish yet. It is tried again. */
  error: z.string().nullable(),
  requestedAt: Timestamp,
});
export type RemovingProfile = z.infer<typeof RemovingProfile>;

/** `removed`: gone, and its credentials are revoked. `removing`: after its provider was cleaned up. */
export const ProfileDeletion = z.object({ state: z.enum(['removed', 'removing']) });
export type ProfileDeletion = z.infer<typeof ProfileDeletion>;

/** Every profile of the organization, disabled ones included, deleted ones not. */
export const ProviderProfileList = z.object({
  items: z.array(ProviderProfileView),
  nextCursor: z.null(),
  /** The kinds a new profile can have on this installation. */
  offeredKinds: z.array(ComputeKind),
  removing: z.array(RemovingProfile),
});
export type ProviderProfileList = z.infer<typeof ProviderProfileList>;

/** A region that a new profile can have. Others can be typed in. */
export const ProviderRegion = z.object({
  kind: ComputeKind,
  region: z.string(),
  /** Where it is, for a person. */
  place: z.string(),
  /** A round trip from the platform in milliseconds, or an estimate. Null when it could not be measured. */
  distanceMs: z.number().nonnegative().nullable(),
});
export type ProviderRegion = z.infer<typeof ProviderRegion>;

/** The nearest first. */
export const ProviderRegionList = z.object({ items: z.array(ProviderRegion), nextCursor: z.null() });
export type ProviderRegionList = z.infer<typeof ProviderRegionList>;

/** One immutable version of a profile's configuration. */
export const ProviderProfileVersionView = z.object({
  version: z.number().int().positive(),
  /** Whether new sessions get this version once the profile is enabled. */
  current: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  capabilities: z.record(z.string(), z.unknown()),
  validation: ProfileValidation,
  credential: CredentialView.nullable(),
  createdAt: Timestamp,
});
export type ProviderProfileVersionView = z.infer<typeof ProviderProfileVersionView>;

/** The detail route and every change of a profile answer with this. */
export const ProviderProfileDetail = ProviderProfileView.extend({
  /** Newest first. */
  versions: z.array(ProviderProfileVersionView),
});
export type ProviderProfileDetail = z.infer<typeof ProviderProfileDetail>;

/** The local provider has nothing to configure. */
export const LocalProviderConfig = z.strictObject({});

/** Asks for the newest release at the time a machine is made, instead of an exact version. */
export const LATEST_VERSION = 'latest';

/** An exact version or `LATEST_VERSION`. */
export const HarnessVersion = z
  .string()
  .regex(/^(?:\d+\.\d+\.\d+(?:-[\w.]+)?|latest)$/, 'must be an exact version or latest');
export type HarnessVersion = z.infer<typeof HarnessVersion>;

/** The versions that were tried with the platform. A test compares them with the harness images. */
export const SUPPORTED_HARNESS_VERSIONS: Record<'claude-code' | 'codex' | 'antigravity', string> = {
  'claude-code': '2.1.358',
  codex: '0.179.0',
  antigravity: '1.6.6',
};

/**
 * Installed on every new machine. An image may contain them already. `latest` is the newest release when the
 * machine is made; it stays when the machine starts again. Of Antigravity only the versions that the
 * platform knows, and the one that Google serves at the moment, can be installed.
 */
const InstalledHarnesses = z
  .array(
    z.strictObject({
      kind: z.enum(['claude-code', 'codex', 'antigravity']),
      version: HarnessVersion,
    }),
  )
  .max(10);

/**
 * When machines get their desktop: installed when somebody opens it for the first time, from the start of
 * each machine on, or never.
 */
export const MachineDesktop = z.enum(['on_demand', 'always', 'off']);
export type MachineDesktop = z.infer<typeof MachineDesktop>;

const DAYTONA_LIMITS = [
  ['cpu', 'cpuMax'],
  ['memoryMib', 'memoryMaxMib'],
  ['diskMib', 'diskMaxMib'],
] as const;
/** What a machine is guaranteed cannot be more than what it may use. */
export function checkDaytonaLimits({
  value,
  issues,
}: z.core.ParsePayload<Partial<Record<(typeof DAYTONA_LIMITS)[number][number], number | undefined>>>): void {
  for (const [least, most] of DAYTONA_LIMITS) {
    const limit = value[most];
    if (limit === undefined || (value[least] ?? 0) <= limit) continue;
    issues.push({ code: 'custom', input: limit, path: [most], message: `must not be less than ${least}` });
  }
}

/**
 * The settings of a Daytona profile that users may choose. The adapter knows the defaults. `cpu`,
 * `memoryMib` and `diskMib` are guaranteed and paid for while a machine runs. `cpuMax`, `memoryMaxMib` and
 * `diskMaxMib` are what it may use. A core is two vCPU.
 */
export const DaytonaProviderConfig = z
  .strictObject({
    /** A region ID. Without it Daytona chooses. */
    region: z.string().min(1).max(200).optional(),
    image: z.string().min(1).max(500).optional(),
    cpu: z.number().positive().optional(),
    cpuMax: z.number().positive().multipleOf(0.5).optional(),
    memoryMib: z.number().int().positive().optional(),
    memoryMaxMib: z.number().int().positive().optional(),
    diskMib: z.number().int().positive().optional(),
    diskMaxMib: z.number().int().positive().optional(),
    harnesses: InstalledHarnesses.optional(),
    desktop: MachineDesktop.optional(),
  })
  .check(checkDaytonaLimits);
export type DaytonaProviderConfig = z.infer<typeof DaytonaProviderConfig>;

/** The settings of an AWS EC2 profile that users may choose. The adapter knows the defaults. */
export const AwsEc2ProviderConfig = z.strictObject({
  /** For example `eu-west-1`. */
  region: z.string().regex(/^[a-z]{2,4}(-[a-z]+)+-\d{1,2}$/, 'must be an AWS region, for example eu-west-1'),
  instanceType: z
    .string()
    .regex(/^[a-z][a-z0-9-]*\.[a-z0-9-]+$/, 'must be an instance type, for example t3.small')
    .optional(),
  /** Ubuntu or something close to it. Without one, the newest image of the current Ubuntu LTS. */
  imageId: z
    .string()
    .regex(/^ami-[0-9a-f]{8,17}$/, 'must be an AMI ID')
    .optional(),
  /** Must give machines a public address. Without one, a default subnet of the default VPC. */
  subnetId: z
    .string()
    .regex(/^subnet-[0-9a-f]{8,17}$/, 'must be a subnet ID')
    .optional(),
  volumeGib: z.number().int().min(8).max(1000).optional(),
  harnesses: InstalledHarnesses.optional(),
  desktop: MachineDesktop.optional(),
});
export type AwsEc2ProviderConfig = z.infer<typeof AwsEc2ProviderConfig>;

/** The settings of a Railway profile that users may choose. */
export const RailwayProviderConfig = z.strictObject({
  projectId: z.uuid(),
  /** Machines are sandboxes in this environment. */
  environment: z.string().trim().min(1).max(200).optional(),
  /** Instead of `environment`, for one that may be renamed. */
  environmentId: z.uuid().optional(),
  /** Without it Railway uses the preferred region of the workspace. */
  region: z.string().min(1).max(200).optional(),
  image: z.string().min(1).max(500).optional(),
  /** Without `cpu` and `memoryMib` Railway uses the defaults of the plan. */
  cpu: z.number().positive().optional(),
  memoryMib: z.number().int().positive().optional(),
  harnesses: InstalledHarnesses.optional(),
  desktop: MachineDesktop.optional(),
});
export type RailwayProviderConfig = z.infer<typeof RailwayProviderConfig>;

const CredentialValue = z.string().trim().min(1).max(10_000);

export const DaytonaProviderCredentials = z.strictObject({ apiKey: CredentialValue });
export const AwsEc2ProviderCredentials = z.strictObject({
  accessKeyId: CredentialValue,
  secretAccessKey: CredentialValue,
  /** Only for temporary credentials. The profile stops working when they expire. */
  sessionToken: CredentialValue.optional(),
});
/** A workspace token. */
export const RailwayProviderCredentials = z.strictObject({ token: CredentialValue });

const ProfileName = z.string().trim().min(1).max(120);

/** In characters. */
export const PROVIDER_NOTE_LIMIT = 200;
/** One line of plain text: line breaks and other control characters become spaces. */
const ProfileNote = z
  .string()
  .overwrite((text) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim())
  .max(PROVIDER_NOTE_LIMIT);
/** An empty note is none. */
const Note = { note: ProfileNote.nullable().optional() };

/** Creates version 1 as a draft. The name is unique in the organization. */
export const CreateProviderProfile = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('local'),
    name: ProfileName,
    ...Note,
    config: LocalProviderConfig.default({}),
  }),
  z.strictObject({
    kind: z.literal('daytona'),
    name: ProfileName,
    ...Note,
    config: DaytonaProviderConfig.default({}),
    credentials: DaytonaProviderCredentials.optional(),
  }),
  z.strictObject({
    kind: z.literal('aws-ec2'),
    name: ProfileName,
    ...Note,
    config: AwsEc2ProviderConfig,
    credentials: AwsEc2ProviderCredentials.optional(),
  }),
  z.strictObject({
    kind: z.literal('railway'),
    name: ProfileName,
    ...Note,
    config: RailwayProviderConfig,
    credentials: RailwayProviderCredentials.optional(),
  }),
]);
export type CreateProviderProfile = z.input<typeof CreateProviderProfile>;

/**
 * What is left out stays. Neither is part of a version: the provider, its settings and its credentials
 * stay as they are. A note that is null or empty is removed.
 */
export const UpdateProviderProfile = z
  .strictObject({ name: ProfileName.optional(), ...Note })
  .refine(({ name, note }) => name !== undefined || note !== undefined, {
    error: 'send a name, a note or both',
  });
export type UpdateProviderProfile = z.infer<typeof UpdateProviderProfile>;

/**
 * Adds a version. What is left out stays as in the latest version. `config` and `credentials` replace
 * the whole of what they name, and must have the shape of the profile's kind.
 */
export const CreateProviderProfileVersion = z
  .strictObject({
    config: z.record(z.string(), z.unknown()).optional(),
    credentials: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(({ config, credentials }) => config !== undefined || credentials !== undefined, {
    error: 'send a config, credentials or both',
  });
export type CreateProviderProfileVersion = z.infer<typeof CreateProviderProfileVersion>;

/** Which version to validate or enable. The latest when left out. */
export const SelectProfileVersion = z.strictObject({ version: z.number().int().positive().optional() });
export type SelectProfileVersion = z.infer<typeof SelectProfileVersion>;
