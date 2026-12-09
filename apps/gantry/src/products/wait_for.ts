import http from 'node:http';
import https from 'node:https';
import { WaitForTimeoutError } from './wait_for_errors.ts';

/**
 * Probe a URL once, returning the status code or `null` on error/timeout. TLS is
 * NOT verified here — readiness is an internal liveness check; the genuine-trust
 * proof is the Lighthouse load, which uses the OS trust store.
 */
export function probe(url: string, timeoutMs = 4000): Promise<number | null> {
  return new Promise((resolve) => {
    const client = url.startsWith('https') ? https : http;
    const request = client.get(
      url,
      { rejectUnauthorized: false, timeout: timeoutMs },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? null);
      },
    );
    request.on('error', () => resolve(null));
    request.on('timeout', () => {
      request.destroy();
      resolve(null);
    });
  });
}

export interface WaitForHttpOptions {
  timeoutMs?: number;
  intervalMs?: number;
  /** Which status codes count as "ready" (default: any 2xx–4xx). */
  accept?: (status: number) => boolean;
}

/**
 * Poll a URL until it returns an accepted status.
 *
 * @throws {WaitForTimeoutError} when the timeout elapses first.
 */
export async function waitForHttp(url: string, options: WaitForHttpOptions = {}): Promise<number> {
  const timeoutMs = options.timeoutMs ?? 90_000;
  const intervalMs = options.intervalMs ?? 1500;
  const accept = options.accept ?? ((status) => status >= 200 && status < 500);

  const start = Date.now();
  let last: number | null = null;
  while (Date.now() - start < timeoutMs) {
    last = await probe(url, Math.min(4000, intervalMs * 2));
    if (last != null && accept(last)) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new WaitForTimeoutError({ url, timeoutMs, lastStatus: last });
}
