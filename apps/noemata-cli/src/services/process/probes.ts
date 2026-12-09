const DEFAULT_TIMEOUT_MS = 1_000;

/**
 * Returns `true` when `GET url` completes within {@link timeoutMs} with a
 * 2xx or 3xx response. Returns `false` for request errors and other status
 * codes.
 *
 * Use for HTTP services whose readiness is gated by a working
 * request handler (e.g. ClickHouse's `/ping`).
 */
export function httpProbe(
  url: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): () => Promise<boolean> {
  return async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}
