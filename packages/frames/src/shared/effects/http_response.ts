import { columnFromArray, int32, utf8 } from '@uwdata/flechette';
import { withAbort } from '@noemata/std/abort.ts';
import { Table } from '@noemata/table/table.ts';
import { Column } from '@noemata/table/column.ts';
import type { EffectHTTPResponse } from './http_transport.ts';
import { HTTPEffectError } from './http_errors.ts';
import { HTTP_BODY_LIMIT } from './http_limits.ts';

/** Read a bounded response into one row with stable Arrow column types. */
export async function httpResponseTable(
  response: EffectHTTPResponse,
  signal: AbortSignal,
): Promise<Table> {
  if (response.status < 200 || response.status >= 300 || response.redirected) {
    await response.body?.cancel();
    throw new HTTPEffectError('status', response.status);
  }
  const headers = responseHeaders(response);
  const text = await responseText(response.body, signal);
  return Table.fromColumns([
    ['status', Column.fromArray([response.status], int32())],
    ['headers', Column.fromArray([headers], undefined, { codec: 'json' })],
    ['body', responseBodyColumn(text, headers['content-type']?.[0] ?? '')],
  ]);
}

function responseHeaders(response: EffectHTTPResponse): Record<string, string[]> {
  const headers: Record<string, string[]> = Object.create(null);
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const [name, value] of response.headers) {
    bytes += encoder.encode(name + value).byteLength;
    if (bytes > HTTP_BODY_LIMIT) {
      void response.body?.cancel().catch(() => {});
      throw new HTTPEffectError('response_size');
    }
    (headers[name.toLowerCase()] ??= []).push(value);
  }
  if (response.headers instanceof Headers) {
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) {
      headers['set-cookie'] = cookies;
    }
  }
  return headers;
}

async function responseText(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
): Promise<string | null> {
  if (!body) {
    return null;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await withAbort(reader.read(), signal);
      if (done) {
        break;
      }
      bytes += value.byteLength;
      if (bytes > HTTP_BODY_LIMIT) {
        throw new HTTPEffectError('response_size');
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return bytes === 0 ? null : chunks.join('');
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function responseBodyColumn(text: string | null, contentType: string): Column {
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  const json = mediaType === 'application/json' || mediaType.endsWith('+json');
  if (!json) {
    return Column.fromArray([text || null], utf8());
  }
  if (text !== null) {
    try {
      JSON.parse(text);
    } catch {
      throw new HTTPEffectError('response_json');
    }
  }
  // Preserve numeric literals that cannot round-trip through JavaScript numbers.
  return new Column(columnFromArray([text], utf8()), { codec: 'json' });
}
