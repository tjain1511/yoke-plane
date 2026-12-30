declare const kind: unique symbol;

/** A UUID tagged with what it identifies, so an organization ID cannot be passed as a user ID. */
export type Id<Kind extends string> = string & { readonly [kind]: Kind };

export type OrganizationId = Id<'organization'>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function parseOrganizationId(value: string): OrganizationId {
  const normalized = value.toLowerCase();
  if (!UUID.test(normalized)) throw new TypeError('organization ID must be a UUID');
  return normalized as OrganizationId;
}
