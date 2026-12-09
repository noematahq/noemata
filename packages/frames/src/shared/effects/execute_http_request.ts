import { withAbort, withScopedSignal } from '@noemata/std/abort.ts';
import type { Table } from '@noemata/table/table.ts';
import type { HTTPTransport, EffectHTTPRequest } from './http_transport.ts';
import { HTTPRequestError } from './http_request_error.ts';
import { HTTPEffectError } from './http_errors.ts';
import { httpResponseTable } from './http_response.ts';

/** One bounded request; the trusted transport owns connection-time destination policy. */
export async function executeHTTPRequest(
  transport: HTTPTransport,
  request: EffectHTTPRequest,
  timeoutMs: number,
  parent: AbortSignal,
): Promise<Table> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new HTTPRequestError('timeout');
  }
  return withScopedSignal(parent, async (scope) => {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = AbortSignal.any([scope, timeout.signal]);
    try {
      signal.throwIfAborted();
      const response = await withAbort(transport(request, signal), signal);
      return await withAbort(httpResponseTable(response, signal), signal);
    } catch (error) {
      parent.throwIfAborted();
      if (timeout.signal.aborted) {
        throw new HTTPEffectError('timeout');
      }
      if (HTTPEffectError.is(error)) {
        throw error;
      }
      // Transport failures may embed URLs, headers, or response bodies; do not retain them as causes.
      throw new HTTPEffectError('transport');
    } finally {
      clearTimeout(timer);
    }
  });
}
