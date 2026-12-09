import { withDeadline } from '@noemata/std/abort.ts';

/**
 * The driver's own default, used when nothing advertises a timeout. Safe
 * everywhere — below ClickHouse Cloud's 3s — and needlessly conservative against
 * a self-hosted server, which is what the probe below is for.
 */
const FALLBACK_IDLE_SOCKET_TTL_MS = 2500;

/**
 * Margin between the server's advertised timeout and ours. Covers clock skew and
 * the timer inaccuracy the driver already warns about; upstream's guidance is
 * 500–1000 ms.
 */
const MARGIN_MS = 1000;

/**
 * Ceiling regardless of what the server advertises. A very long-lived idle socket
 * is more likely to have been dropped by something in between that never told us
 * — a load balancer, a NAT table — than to still be good.
 */
const MAX_IDLE_SOCKET_TTL_MS = 10_000;

/** How long the probe may take before we stop waiting and use the fallback. */
const PROBE_TIMEOUT_MS = 2000;

/**
 * Derive how long an idle socket may be reused, from what the server says.
 *
 * The failure this avoids is the client reusing a socket the server has already
 * closed, which surfaces as an `ECONNRESET` on a request that did nothing wrong.
 * The rule everyone converges on is "stay strictly below the server's timeout",
 * and the driver makes you configure that by hand — its default of 2500 ms is
 * sized for ClickHouse Cloud's 3s and throws away good sockets against a
 * self-hosted server advertising 30s, paying a fresh connect on every gap.
 *
 * So ask instead. This is undici's arithmetic — `min(hint − margin, max)` — which
 * it applies to the same problem on the `fetch` path.
 */
export function deriveIdleSocketTTL(advertisedTimeoutMs: number | undefined): number {
  if (advertisedTimeoutMs === undefined) {
    return FALLBACK_IDLE_SOCKET_TTL_MS;
  }
  // A server advertising less than the margin gets the smallest useful value
  // rather than a negative one; below that, reuse is not worth attempting.
  return Math.max(
    Math.min(advertisedTimeoutMs - MARGIN_MS, MAX_IDLE_SOCKET_TTL_MS),
    FALLBACK_IDLE_SOCKET_TTL_MS,
  );
}

/**
 * Ask the server how long it keeps an idle connection, in milliseconds.
 *
 * `/ping` needs no credentials and still carries the header — ClickHouse sends it
 * even on a 403 — so this runs once when a channel opens, before it has any. Any
 * network or deadline failure returns `undefined` so the caller can fall back.
 * Caller cancellation propagates.
 */
export async function probeKeepAliveTimeout(
  hosts: string,
  signal: AbortSignal | null,
): Promise<number | undefined> {
  signal?.throwIfAborted();
  try {
    const url = new URL(hosts);
    url.pathname = '/ping';
    return await withDeadline(signal, PROBE_TIMEOUT_MS, async (probeSignal) => {
      const response = await fetch(url, { signal: probeSignal });
      // Consume the body before returning the socket to the pool.
      await response.text();
      return parseKeepAliveTimeout(response.headers.get('keep-alive'));
    });
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

/** `timeout=30, max=9999` → `30_000`. */
export function parseKeepAliveTimeout(header: string | null): number | undefined {
  const [, seconds] = /timeout=(\d+)/i.exec(header ?? '') ?? [];
  if (seconds === undefined) {
    return undefined;
  }
  const parsed = Number(seconds);
  return Number.isFinite(parsed) && parsed > 0 ? parsed * 1000 : undefined;
}
