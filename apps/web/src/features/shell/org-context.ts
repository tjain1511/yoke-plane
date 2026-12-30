import type { Me, Organization } from '@yoke/contracts';
import { createContext, useContext } from 'react';
import { accessOf } from '../../lib/access.ts';

export interface OrgContextValue {
  me: Me;
  organization: Organization;
}

export const OrgContext = createContext<OrgContextValue | null>(null);

/** The organization in the address, the signed-in person, and what they may do there. */
export function useOrg() {
  const value = useContext(OrgContext);
  if (!value) throw new Error('useOrg must be used inside OrgLayout');
  const { me, organization } = value;
  return { me, organization, slug: organization.slug, access: accessOf(organization.role) };
}
