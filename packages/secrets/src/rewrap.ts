import { type Db, listOrganizationRefs, withTenant } from '@yoke/db';
import type { RewrapReport, SecretStore } from './store.ts';

const PAGE = 200;

/** Moves the secrets of every organization to the current key-encryption key. Safe to repeat. */
export async function rewrapAll(db: Db, store: SecretStore): Promise<RewrapReport> {
  const total: RewrapReport = { rewrapped: 0, unreadable: 0 };
  let after: string | null = null;
  for (;;) {
    const ids: string[] = await listOrganizationRefs(db, { after, limit: PAGE });
    for (const organizationId of ids) {
      const { rewrapped, unreadable } = await withTenant(db, { organizationId }, (trx) =>
        store.rewrap(trx, { organizationId }),
      );
      total.rewrapped += rewrapped;
      total.unreadable += unreadable;
    }
    after = ids.at(-1) ?? null;
    if (ids.length < PAGE) return total;
  }
}
