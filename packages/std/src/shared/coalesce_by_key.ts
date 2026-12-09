/**
 * Memoize an async lookup per key, holding the **in-flight** promise so
 * concurrent callers coalesce onto one execution rather than racing.
 *
 * A rejection is evicted, so the next caller retries instead of inheriting a
 * failure forever. Nothing is otherwise evicted: this is for answers that are
 * stable for the memo's lifetime, and the caller owns that lifetime by owning
 * the returned function.
 *
 * It deliberately takes no `AbortSignal`. The entry outlives any one caller, so
 * letting one cancel it would cancel the lookup every other caller is waiting
 * on; a caller that needs to give up wraps the result (see `untilAborted`),
 * which abandons its own await and leaves the shared entry running.
 */
export function coalesceByKey<T>(fetch: (key: string) => Promise<T>): (key: string) => Promise<T>;
/** As above, over any input, memoized by the string `keyOf` derives from it. */
export function coalesceByKey<T, K>(
  fetch: (input: K) => Promise<T>,
  keyOf: (input: K) => string,
): (input: K) => Promise<T>;
export function coalesceByKey<T, K>(
  fetch: (input: K) => Promise<T>,
  keyOf: (input: K) => string = String,
): (input: K) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (input) => {
    const key = keyOf(input);
    let entry = cache.get(key);
    if (entry === undefined) {
      entry = fetch(input);
      cache.set(key, entry);
      entry.catch(() => cache.delete(key));
    }
    return entry;
  };
}
