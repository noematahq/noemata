/**
 * Throw if `signal` has aborted, preferring the caller's own abort reason so
 * cancellation surfaces as itself rather than as a query failure.
 *
 * Mandatory but nullable: a caller with no lifetime passes an explicit `null`.
 */
export function checkAborted(signal: AbortSignal | null): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException('The operation was aborted.', 'AbortError');
  }
}

/**
 * Normalize `@clickhouse/client`'s optional `abort_signal` to the shim's
 * `AbortSignal | null`. The one place `undefined` becomes `null`, so the rest
 * of the shim speaks a single spelling for "no lifetime".
 */
export function toSignal(abortSignal: AbortSignal | undefined): AbortSignal | null {
  return abortSignal ?? null;
}
