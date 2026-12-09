/**
 * Map `items` through `mapper` with at most `concurrency` calls in flight.
 * A worker pool over a shared cursor: each worker pulls the next index off
 * `nextIndex++` until the list is drained, so uneven per-item durations don't
 * leave workers idle waiting on a slot. Results land in a new array by input
 * order. The pool starts `min(concurrency, items.length)` workers, so an
 * empty list resolves immediately with `[]`.
 *
 * Errors propagate: the first mapper rejection rejects the whole call, and
 * no further item starts. The surviving in-flight tasks still settle in the
 * background — a mapper that needs cancellation on failure gets the enclosing
 * `AbortSignal` from the caller and observes it itself.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`concurrency must be a positive integer, got ${concurrency}`);
  }
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  let failed = false;
  const runWorker = async (): Promise<void> => {
    while (!failed && nextIndex < items.length) {
      const position = nextIndex++;
      try {
        results[position] = await mapper(items[position]!, position);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, runWorker));
  return results;
}
