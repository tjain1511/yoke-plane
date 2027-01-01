import type { UnavailableResource } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { availabilityChange } from './availability.ts';

const missing = (id: string, code: UnavailableResource['code'] = 'sign_in_required') =>
  ({ kind: 'connection', id, name: id, code, reason: 'its sign-in has expired' }) as const;
const nothing = { lost: [], regained: [], forgotten: [] };

it('is said once until the state changes', () => {
  const a = missing('a');
  expect(availabilityChange([], { missing: [a], working: [] })).toEqual({ ...nothing, lost: [a] });
  expect(availabilityChange([a], { missing: [a], working: [] })).toEqual(nothing);
  // In other words, and for another reason.
  const reworded = { ...a, reason: 'it expired' };
  expect(availabilityChange([a], { missing: [reworded], working: [] })).toEqual(nothing);
  const disabled = missing('a', 'disabled');
  expect(availabilityChange([a], { missing: [disabled], working: [] }).lost).toEqual([disabled]);
});

it('is said once more when it works again, and not when the session does not have it any more', () => {
  const a = missing('a');
  const now = { kind: 'connection', id: 'a', name: 'renamed' } as const;
  expect(availabilityChange([a], { missing: [], working: [now] })).toEqual({ ...nothing, regained: [now] });
  expect(availabilityChange([a], { missing: [], working: [] })).toEqual({ ...nothing, forgotten: [a] });
  expect(availabilityChange([a], { missing: [], working: [], unknown: [a] })).toEqual(nothing);
  // The same ID of another kind is something else.
  const other = { ...now, kind: 'skill' } as const;
  expect(availabilityChange([a], { missing: [], working: [other] }).regained).toEqual([]);
});
