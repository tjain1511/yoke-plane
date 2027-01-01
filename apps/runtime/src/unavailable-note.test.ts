import type { UnavailableResource } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { unavailableNote } from './unavailable-note.ts';

const unavailable: UnavailableResource[] = [
  {
    kind: 'connection',
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Staging',
    code: 'sign_in_required',
    reason: 'its AWS sign-in has expired',
  },
];

it('tells the agent what is missing and why', () => {
  expect(unavailableNote({ input: 'hello', unavailable })).toContain(
    'This turn started without the connection "Staging": its AWS sign-in has expired.',
  );
  expect(unavailableNote({ input: 'hello', availableAgain: ['Staging'] })).toBe(
    '[Environment of this session, not written by the person: Available again: "Staging".]',
  );
});

it('says nothing when nothing is missing, and nothing before a command', () => {
  expect(unavailableNote({ input: 'hello', unavailable: [] })).toBeUndefined();
  expect(unavailableNote({ input: 'hello' })).toBeUndefined();
  expect(unavailableNote({ input: '/compact', unavailable })).toBeUndefined();
});
