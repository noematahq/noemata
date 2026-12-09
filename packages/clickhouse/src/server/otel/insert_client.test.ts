import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { type InsertableNodeClient, clickhouseClientInsertClient } from './insert_client.ts';

interface CapturedExec {
  query: string;
  values: Readable;
  clickhouse_settings?: Record<string, string>;
}

function fakeClient(): { calls: CapturedExec[]; client: InsertableNodeClient } {
  const calls: CapturedExec[] = [];
  const client = {
    async exec(params: {
      query: string;
      values?: unknown;
      clickhouse_settings?: Record<string, string>;
    }): Promise<{ stream: Readable }> {
      calls.push({
        query: params.query,
        values: params.values as Readable,
        clickhouse_settings: params.clickhouse_settings,
      });
      return { stream: Readable.from([]) };
    },
  } as unknown as InsertableNodeClient;
  return { calls, client };
}

async function drainNodeStream(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

describe('clickhouseClientInsertClient', () => {
  it('execs a raw INSERT ... FORMAT statement carrying the encoded bytes', async () => {
    const { calls, client } = fakeClient();
    const adapter = clickhouseClientInsertClient(client);
    const data = new Uint8Array([0x01, 0x02, 0x03, 0xff]);
    await adapter.insert({
      table: 'otel.otel_traces',
      format: 'RowBinaryWithNamesAndTypes',
      data,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toBe('INSERT INTO otel.otel_traces FORMAT RowBinaryWithNamesAndTypes');
    const body = await drainNodeStream(calls[0].values);
    expect(body).toEqual(data);
    expect(calls[0].clickhouse_settings).toBeUndefined();
  });

  // The bug this guards: `Readable.from` defaults to object mode, and an
  // object-mode stream makes the real client JSON-encode every chunk —
  // which it refuses to do for RowBinary, failing the insert outright.
  it('passes values as a byte stream, not an object-mode stream', async () => {
    const { calls, client } = fakeClient();
    const adapter = clickhouseClientInsertClient(client);
    await adapter.insert({
      table: 'otel.otel_traces',
      format: 'RowBinaryWithNamesAndTypes',
      data: new Uint8Array([0x01]),
    });
    expect(calls[0].values.readableObjectMode).toBe(false);
  });

  it('forwards per-insert settings as clickhouse_settings', async () => {
    const { calls, client } = fakeClient();
    const adapter = clickhouseClientInsertClient(client);
    await adapter.insert({
      table: 'otel.otel_traces',
      format: 'RowBinaryWithNamesAndTypes',
      data: new Uint8Array([0x01]),
      settings: { input_format_with_types_use_header: '0' },
    });
    expect(calls[0].clickhouse_settings).toEqual({ input_format_with_types_use_header: '0' });
  });
});
