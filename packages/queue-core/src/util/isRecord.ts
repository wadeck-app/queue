/** True for a plain JSON-like object (not null, not an array); lets unknown data be read without a cast. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value as a record, or a thrown error naming what was expected; for code that knows the shape and wants it narrowed without a cast. */
export function asRecord(value: unknown, what = 'value'): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${what} is not a plain object`);
  }
  return value;
}
