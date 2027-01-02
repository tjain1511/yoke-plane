import { z } from 'zod';
import { ImageOffer } from './attachments.ts';
import { HarnessKind, Id } from './common.ts';
import { CompactionSupport } from './compaction.ts';
import { PermissionMode, PermissionModeView } from './modes.ts';

/**
 * The name of a model as a harness knows it. It becomes an argument of a command line, so it can
 * neither look like an option nor hold a space.
 */
export const ModelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/, {
  error: 'must be the name of a model: letters, digits and . _ : / @ [ ] -',
});
export type ModelId = z.infer<typeof ModelId>;

/** How much a model thinks before it answers, least first. No model knows all of them. */
export const ReasoningEffort = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
export type ReasoningEffort = z.infer<typeof ReasoningEffort>;

/** What a session or a turn uses. Null is what applies when nobody chooses. */
export const ModelChoice = z.object({
  model: ModelId.nullable(),
  reasoningEffort: ReasoningEffort.nullable(),
});
export type ModelChoice = z.infer<typeof ModelChoice>;

/**
 * A choice in a request. What is left out stays as it is, and null goes back to the default. With a
 * new model and no effort, the effort stays if the new model has it.
 */
export const ModelChange = ModelChoice.partial();
export type ModelChange = z.infer<typeof ModelChange>;

/** Everything a session can choose for its turns. Null follows the settings. */
export const TurnChoice = ModelChoice.extend({ permissionMode: PermissionMode.nullable() });
export type TurnChoice = z.infer<typeof TurnChoice>;

/** A choice in a request. What is left out stays as it is, and null goes back to the default. */
export const TurnChange = TurnChoice.partial();
export type TurnChange = z.infer<typeof TurnChange>;

/** A model that a harness adapter was tested with. */
export const HarnessModel = z.object({
  id: ModelId,
  label: z.string(),
  description: z.string().nullable(),
  /** The harness takes it by itself. No model says so when that depends on the account. */
  isDefault: z.boolean(),
  /** Empty: its effort cannot be chosen. */
  efforts: z.array(ReasoningEffort),
  acceptsImages: z.boolean(),
  /**
   * What answers of it are signed with, where that is more than `id`. A date, a variant or the effort may
   * follow it.
   */
  reportedAs: ModelId.optional(),
});
export type HarnessModel = z.infer<typeof HarnessModel>;

/** What a harness adapter declares about the models of its harness. */
export interface ModelCatalogue {
  /** The version of the harness that the list comes from. Null when it has none. */
  testedWith: string | null;
  /** Empty: the harness does not let anybody choose. */
  models: readonly HarnessModel[];
}

/** What a person can do with a harness while something runs next to its main agent. */
export const BackgroundSupport = z.object({
  /** It reads a message while a turn runs. Without it each message waits for the end of the turn. */
  messages: z.boolean(),
  /** The main agent can be stopped alone. */
  keepsBackground: z.boolean(),
});
export type BackgroundSupport = z.infer<typeof BackgroundSupport>;

/** The models and the permission modes of one harness, as the caller can use them in a project. */
export const HarnessModelsView = z.object({
  harness: HarnessKind,
  /** The version of the harness that the list comes from. Null when it has none. */
  testedWith: z.string().nullable(),
  /** Empty: the harness does not let anybody choose. */
  models: z.array(
    HarnessModel.extend({
      allowed: z.boolean(),
      /** Why it is not allowed. */
      reason: z.string().nullable(),
    }),
  ),
  /** Whether a model may be named that is not in `models`. */
  customAllowed: z.boolean(),
  /** The efforts to offer for such a model. */
  customEfforts: z.array(ReasoningEffort),
  /** What a session gets that chooses nothing. A null model: the harness decides. */
  default: ModelChoice,
  /** The efforts to offer while no model is chosen. */
  defaultEfforts: z.array(ReasoningEffort),
  /** Why the effort cannot be chosen, when a setting is in the way. */
  effortLocked: z.string().nullable(),
  /** The permission modes of the harness, least strict first. */
  modes: z.array(PermissionModeView),
  /** Without it the harness cannot ask, so `ask` refuses what would need an answer. */
  liveApproval: z.boolean(),
  /** The mode of a session that chooses none. */
  defaultMode: PermissionMode,
  images: ImageOffer,
  background: BackgroundSupport,
  compaction: CompactionSupport,
});
export type HarnessModelsView = z.infer<typeof HarnessModelsView>;

/** Without a project: what the organization and the caller's own settings say. */
export const HarnessModelsQuery = z.object({ projectId: Id.optional() });
