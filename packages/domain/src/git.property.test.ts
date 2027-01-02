import { BranchPattern, GitRef } from '@yoke/contracts';
import { arbitraryOf, fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { shortId, slugOf, workBranchName } from './git.ts';

const title = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 80 }),
  fc.lorem(),
  fc.constantFrom('', '{id}', '$&', '../..', 'x.lock', '@{', 'Über Ärger', '-'),
);

it('the branch of a session is one that git accepts and no other session has, whatever its title is', () => {
  const pattern = fc.oneof(
    arbitraryOf(BranchPattern),
    fc
      .array(fc.constantFrom('{title}', 'a', '.', '/', '-', '_', 'lock', '{id}'))
      .map((parts) => `${parts.join('')}{id}`),
  );
  fc.assert(
    fc.property(pattern, title, fc.uuid(), (pattern, title, id) => {
      fc.pre(BranchPattern.safeParse(pattern).success);
      const name = workBranchName(pattern, { id, title });
      expect(GitRef.safeParse(name).error).toBeUndefined();
      expect(name).toContain(shortId(id));
    }),
  );
});

it('a title as a part of a name is short, and making it again changes nothing', () => {
  fc.assert(
    fc.property(title, (title) => {
      const slug = slugOf(title);
      expect(slug).toMatch(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/);
      expect(slug.length).toBeLessThanOrEqual(40);
      expect(slugOf(slug)).toBe(slug);
    }),
  );
});
