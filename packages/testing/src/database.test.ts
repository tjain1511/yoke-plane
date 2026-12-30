import { expect, it } from 'vitest';
import { withDatabase } from './database.ts';

it('changes only the database name', () => {
  expect(withDatabase('postgres://u:p%40ss@db:5432/yoke?sslmode=disable', 'other')).toBe(
    'postgres://u:p%40ss@db:5432/other?sslmode=disable',
  );
});
