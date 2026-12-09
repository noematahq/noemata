/**
 * Normalize a generator's return — a single value, an array, a sync
 * iterable, or an async iterable — into a uniform async stream. Used at
 * the boundary of `.generator(fn)` so downstream code (writers, merges)
 * only deals with one shape.
 */
export async function* flatten<T>(
  value: T | readonly T[] | Iterable<T> | AsyncIterable<T> | null | undefined,
): AsyncIterable<T> {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === 'object') {
    if (Symbol.asyncIterator in value) {
      yield* value as AsyncIterable<T>;
      return;
    }
    if (Symbol.iterator in value) {
      yield* value as Iterable<T>;
      return;
    }
  }
  yield value as T;
}
