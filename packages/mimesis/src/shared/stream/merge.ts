/**
 * Race-based merge: pull from N sources in parallel, yield whichever
 * resolves first. Each source advances at its own pace; a slow source
 * does not stall fast ones. Order between sources is not guaranteed
 * (interleaved, not sorted-by-timestamp).
 *
 * Determinism caveat: when merged sources share mutable state (e.g. one
 * `ctx.rand`), the consumption order depends on Promise resolution
 * order. As long as every source's per-item body stays fully
 * synchronous, V8's FIFO microtask scheduling makes the interleave
 * deterministic per-seed; introduce a real `await` inside any merged
 * generator and the same seed will yield different IDs run to run.
 * For independent determinism, fork the RNG per source via `rand.fork()`.
 *
 * Error semantics: any source rejecting tears down the rest via the
 * `finally` block — there is no per-source isolation.
 */
export async function* merge<T>(...sources: AsyncIterable<T>[]): AsyncIterable<T> {
  const iterators = sources.map((s) => s[Symbol.asyncIterator]());
  type Tagged = { idx: number; result: IteratorResult<T> };
  const pending: (Promise<Tagged> | null)[] = iterators.map((it, idx) =>
    it.next().then((result) => ({ idx, result })),
  );
  let active = pending.length;
  try {
    while (active > 0) {
      const live = pending.filter((p): p is Promise<Tagged> => p !== null);
      const { idx, result } = await Promise.race(live);
      if (result.done) {
        pending[idx] = null;
        active--;
        continue;
      }
      yield result.value;
      pending[idx] = iterators[idx].next().then((r) => ({ idx, result: r }));
    }
  } finally {
    await Promise.allSettled(iterators.map((it) => it.return?.(undefined)));
  }
}
