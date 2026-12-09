/**
 * Creates an `Error` with `name` set to `'AbortError'`, matching the
 * pattern used by `fetch()` and `AbortController`.
 */
export function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * The abort reason for a signal whose work has settled. One instance serves
 * every such abort: `abort()` without a reason constructs a `DOMException` and
 * captures its stack trace on each call.
 */
export const SETTLED_ABORT_REASON = new DOMException('This operation was aborted', 'AbortError');

/**
 * Race a `Promise` against an `AbortSignal`. If the signal fires before
 * the promise settles, the returned promise rejects with an `AbortError`.
 *
 * ```ts
 * const result = await withAbort(fetch(url), signal);
 * ```
 */
export function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

/**
 * Runs `work` with a signal that aborts when `parent` aborts or when `work`
 * finishes. A subscription that `work` ties to the signal therefore ends with
 * the call. The listener on `parent` is removed when `work` finishes.
 */
export async function withScopedSignal<T>(
  parent: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const scope = new AbortController();
  const stopListening = onAbort(parent, () => scope.abort(parent.reason));
  try {
    return await work(scope.signal);
  } finally {
    stopListening();
    scope.abort(SETTLED_ABORT_REASON);
  }
}

/**
 * Runs `work` with a signal that aborts when `parent` aborts, when `ms`
 * milliseconds pass, or when `work` settles. The deadline aborts the signal
 * with a `TimeoutError`. The helper clears the timer and removes its listener
 * from `parent` when `work` settles. Pass `null` when the deadline is the only
 * lifetime.
 *
 * Use this instead of `AbortSignal.any([parent, AbortSignal.timeout(ms)])`.
 * Node 24 keeps that composite reachable for the life of the process once
 * another `AbortSignal.any` receives it.
 */
export async function withDeadline<T>(
  parent: AbortSignal | null,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const scope = new AbortController();
  const stopListening = parent === null ? null : onAbort(parent, () => scope.abort(parent.reason));
  const timer = setTimeout(
    () => scope.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
    ms,
  );
  try {
    return await work(scope.signal);
  } finally {
    clearTimeout(timer);
    stopListening?.();
    scope.abort(SETTLED_ABORT_REASON);
  }
}

/**
 * Calls `listener` once when `signal` aborts, or at once when `signal` has
 * already aborted. A listener added with `addEventListener` alone never runs
 * for a signal that aborted earlier. Returns a function that removes the
 * listener.
 */
export function onAbort(signal: AbortSignal, listener: () => void): () => void {
  if (signal.aborted) {
    listener();
    return () => {};
  }
  signal.addEventListener('abort', listener, { once: true });
  return () => signal.removeEventListener('abort', listener);
}

/**
 * Wait `ms`, or reject with an `AbortError` when `signal` fires first. The
 * timer is cleared either way, so a waiting loop (a retry backoff, a poll
 * for another instance's progress) never outlives its owner. `null` is the
 * explicit choice for a wait with no lifetime to bind to.
 */
export function sleep(ms: number, signal: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortError());
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Type guard for errors produced by `AbortController.abort()`,
 * `fetch()`, or `abortError()`. Matches on the `AbortError` name alone,
 * NOT `instanceof Error`: a browser `fetch`/`XHR` abort rejects with a
 * `DOMException`, which is not an `Error` instance, so an `instanceof`
 * gate would misclassify the most common browser cancellation as a
 * failure.
 */
export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Whether `err` is, or is entirely caused by, aborts. Walks the `cause`
 * chain and recurses into `AggregateError.errors` (the shape batched
 * async values reject with) — a batch counts as an abort only when
 * EVERY member does, so a real failure batched alongside aborts still
 * surfaces. Use when an abort may arrive wrapped (e.g. an
 * `ExpressionError` around an aborted query) and cancellation must not
 * be treated as failure.
 *
 * Guards against a cyclic error graph (a self-referential `cause`, or an
 * `AggregateError` reachable from itself) with a visited set, so it
 * returns instead of looping forever — matching the cycle-safe cause
 * walk the engine already uses for source resolution.
 */
export function hasAbortCause(err: unknown, seen: Set<unknown> = new Set()): boolean {
  for (let current: unknown = err; current instanceof Error; current = current.cause) {
    if (seen.has(current)) {
      return false;
    }
    seen.add(current);
    if (isAbortError(current)) {
      return true;
    }
    if (
      current instanceof AggregateError &&
      current.errors.length > 0 &&
      current.errors.every((inner) => hasAbortCause(inner, seen))
    ) {
      return true;
    }
  }
  return false;
}
