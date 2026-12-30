/** One page of a list, in the shape of `page()` in @yoke/contracts. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** The cursor did not come from an earlier page. Report it as `validation_failed`. */
export class InvalidCursorError extends Error {
  override readonly name = 'InvalidCursorError';
  constructor() {
    super('invalid page cursor');
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A cursor that is the ID of the last row. */
export function idCursor(cursor: string): string {
  if (!UUID.test(cursor)) throw new InvalidCursorError();
  return cursor;
}
