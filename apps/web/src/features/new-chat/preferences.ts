import { HarnessKind, Id, ModelId, PermissionMode, ReasoningEffort } from '@yoke/contracts';
import { z } from 'zod';

const HarnessPreferences = z.object({
  /** An account, or a pool, as in `account-pools.ts`. */
  account: z.string().optional(),
  model: ModelId.nullable().optional(),
  reasoningEffort: ReasoningEffort.nullable().optional(),
});

/** What a person chose last. Only IDs and names, and only a wish: it may no longer be possible. */
export const Preferences = z.object({
  projectId: Id.optional(),
  harness: HarnessKind.optional(),
  providerProfileId: Id.optional(),
  permissionMode: PermissionMode.optional(),
  harnesses: z.partialRecord(HarnessKind, HarnessPreferences).optional(),
});
export type Preferences = z.infer<typeof Preferences>;
export type HarnessPreferences = z.infer<typeof HarnessPreferences>;

// Kept in the browser. A setting would be locked, versioned and audited on every pick, which is made for
// rules and not for habits.
const storageKey = (userId: string, organizationId: string) => `yoke.new-chat.v1:${userId}:${organizationId}`;

export function readPreferences(userId: string, organizationId: string): Preferences {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(userId, organizationId)) ?? '{}');
    return Preferences.safeParse(stored).data ?? {};
  } catch {
    // Not readable, or storage is off.
    return {};
  }
}

export function savePreferences(userId: string, organizationId: string, preferences: Preferences) {
  try {
    localStorage.setItem(storageKey(userId, organizationId), JSON.stringify(preferences));
  } catch {
    // Storage is off or full: the choice still holds on this page.
  }
}

/** Adds what goes with one harness, and keeps the rest. */
export const withHarness = (
  preferences: Preferences,
  kind: HarnessKind,
  change: HarnessPreferences,
): Preferences => ({
  ...preferences,
  harnesses: { ...preferences.harnesses, [kind]: { ...preferences.harnesses?.[kind], ...change } },
});
