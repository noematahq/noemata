import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

const catalog = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/clickhouse/frames/views/catalog.frame.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  view: {
    tables: {
      columns: { table: { with: { ColumnsHash: { value: { expression: string } } } } };
    };
  };
};
const expression = catalog.view.tables.columns.table.with.ColumnsHash.value.expression;
let client: ClickHouseClientLike;
const lifetime = new AbortController();

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
});

it('hashes column identities independently of row order while preserving names, types, and boundaries', async () => {
  const response = await client.query({
    query: `SELECT Schema, toString(${expression}) AS Hash
      FROM values('Schema String, name String, type String',
        ('original', 'a', 'UInt8'), ('original', 'b', 'String'),
        ('reordered', 'b', 'String'), ('reordered', 'a', 'UInt8'),
        ('renamed', 'c', 'UInt8'), ('renamed', 'b', 'String'),
        ('retyped', 'a', 'UInt16'), ('retyped', 'b', 'String'),
        ('removed', 'a', 'UInt8'),
        ('added', 'a', 'UInt8'), ('added', 'b', 'String'), ('added', 'c', 'UInt8'),
        ('concatenated', 'a:UInt8b', 'String'))
      GROUP BY Schema ORDER BY Schema`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const rows = await response.json<{ Schema: string; Hash: string }>();
  const hashes = Object.fromEntries(rows.map((row) => [row.Schema, row.Hash]));
  expect(Object.fromEntries(rows.map((row) => [row.Schema, row.Hash === hashes.original]))).toEqual(
    {
      added: false,
      concatenated: false,
      original: true,
      removed: false,
      renamed: false,
      reordered: true,
      retyped: false,
    },
  );
});
