import { collectErrorMessages } from '@noemata/std/error.ts';

/** Calls a ClickHouse ping and reports whether the server is reachable before it times out. */
type PingProbe = () => Promise<{ success: true } | { success: false; error: string }>;

/**
 * Calls the reachability probe with a timeout. A stalled host cannot consume
 * the caller's full timeout budget.
 */
export async function checkConnectivity(
  ping: PingProbe,
  timeoutMs = 5_000,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    const pingResult = ping();
    // The ping may reject after the timeout wins. Handle that rejection here.
    pingResult.catch(() => {});
    const result = await Promise.race([pingResult, timeout]);
    return result.success ? { ok: true } : { ok: false, reason: result.error };
  } catch (error) {
    return { ok: false, reason: describeConnectionError(error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns the first informative message in the error tree. Node's dual-stack
 * `AggregateError [ECONNREFUSED]` can have an empty top-level message.
 */
function describeConnectionError(error: unknown): string {
  return collectErrorMessages(error)[0] ?? 'connection failed';
}
