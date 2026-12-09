import { expect, it } from 'vitest';
import { tableFromIPCBytes, tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import { httpResponseTable } from './http_response.ts';

it('preserves JSON numeric literals in Arrow storage and checkpoints', async () => {
  const controller = new AbortController();
  try {
    const text = '{"id":9007199254740993,"value":1e400,"decimal":0.1234567890123456789}';
    const table = await httpResponseTable(
      new Response(text, { headers: { 'content-type': 'application/json' } }),
      controller.signal,
    );
    const restored = tableFromIPCBytes(tableToIPCBytes(table));
    expect(
      [table, restored].map((value) => ({
        body: value.toArrow().getChild('body')?.toArray(),
        codec: value.getChild('body').meta.codec,
      })),
    ).toEqual([
      { body: [text], codec: 'json' },
      { body: [text], codec: 'json' },
    ]);
  } finally {
    controller.abort();
  }
});
