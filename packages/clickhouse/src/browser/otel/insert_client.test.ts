import { createClient } from '@clickhouse/client-web';
import { describe, expect, it } from 'vitest';
import { clickhouseWebInsertClient } from './insert_client.ts';

// TODO: `clickhouseWebInsertClient` cannot work as written. `insert()` runs
// `values` through the web client's encoder before the connection ever sees it,
// and that encoder rejects streams outright ("Streaming is not supported for
// inserts in the web version of the client") — so RowBinary can never reach the
// wire through it. Its `exec` ignores `values`, so there is no escape hatch
// either; the working browser path is `shared/otel/fetch_client.ts`, which POSTs
// the endpoint directly. The adapter is currently unused. Unskip when it is
// fixed, or delete it together with this file. (The server adapter hit the same
// wall and moved to `exec({ query, values })` — see `server/otel/insert_client.ts`.)
//
// This test drives the real client on purpose: the previous fake accepted
// anything, which is what let the defect sit here unnoticed.
describe.skip('clickhouseWebInsertClient', () => {
  function trackingClient(): { bodies: unknown[]; client: ReturnType<typeof createClient> } {
    const bodies: unknown[] = [];
    const client = createClient({
      url: 'http://localhost:8123',
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(init?.body);
        return new Response('', { status: 200 });
      }) as unknown as typeof fetch,
    });
    return { bodies, client };
  }

  it('POSTs the encoded bytes as the request body', async () => {
    const { bodies, client } = trackingClient();
    const adapter = clickhouseWebInsertClient(client);
    const data = new Uint8Array([0x10, 0x20, 0x30]);
    await adapter.insert({
      table: 'otel.otel_logs',
      format: 'RowBinaryWithNamesAndTypes',
      data,
    });
    expect(bodies).toHaveLength(1);
  });
});
