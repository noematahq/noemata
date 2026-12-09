import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestClient } from '../../shared/testing/test_client.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';

let client: ClickHouseClientLike;
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  await client.close();
});

function packFile(path: URL): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const QUERIES = packFile(
  new URL(
    '../../../../../packages/integrations/clickhouse/frames/views/queries.frame.json',
    import.meta.url,
  ),
) as { view: { tables: { view_executions: { table: { where: string } } } } };
const DATABASE = packFile(
  new URL(
    '../../../../../packages/integrations/core/@core/views/database.frame.json',
    import.meta.url,
  ),
) as { view: { tables: { rollup_inserts: { table: { where: string } } } } };
const RESOURCES = packFile(
  new URL(
    '../../../../../packages/integrations/noemata/frames/resources/resources.templates.json',
    import.meta.url,
  ),
);

async function rows<T>(query: string): Promise<T[]> {
  const result = await client.query({ query, format: 'JSONEachRow' });
  return result.json<T>();
}

/** Sample `system.query_views_log` rows for async-insert placeholders and executions. */
const VIEW_LOG = `SELECT * FROM values(
  'label String, status String, view_name String, ProfileEvents Map(String, UInt64), view_duration_ms UInt64, read_rows UInt64, written_rows UInt64, peak_memory_usage Int64',
  ('placeholder of a queued async insert', 'QueryFinish', 'db.noemata_rollup_a__0123abcd_mv', map(), 0, 0, 0, 0),
  ('executed, every counter zero', 'QueryFinish', 'db.noemata_rollup_a__0123abcd_mv', map('Query', 1), 0, 0, 0, 0),
  ('executed without profile events, with a duration', 'QueryFinish', 'db.noemata_rollup_a__0123abcd_mv', map(), 3, 0, 0, 0),
  ('executed without profile events, with written rows', 'QueryFinish', 'db.noemata_rollup_a__0123abcd_mv', map(), 0, 0, 5, 0),
  ('executed without profile events, with released memory', 'QueryFinish', 'db.noemata_rollup_a__0123abcd_mv', map(), 0, 0, 0, -4096))`;

test('view execution filters exclude placeholders and retain executions without profile events', async () => {
  const kept = async (where: string) =>
    (
      await rows<{ label: string }>(`SELECT label FROM (${VIEW_LOG}) WHERE ${where} ORDER BY label`)
    ).map(({ label }) => label);
  const executions = [
    'executed without profile events, with a duration',
    'executed without profile events, with released memory',
    'executed without profile events, with written rows',
    'executed, every counter zero',
  ];
  expect({
    view_executions: await kept(QUERIES.view.tables.view_executions.table.where),
    rollup_inserts: await kept(DATABASE.view.tables.rollup_inserts.table.where),
  }).toEqual({ view_executions: executions, rollup_inserts: executions });
});

/** Returns the first string under `key` that is not a query-column reference. */
function expressionOf(node: unknown, key: string): string | undefined {
  if (Array.isArray(node)) {
    return node.map((item) => expressionOf(item, key)).find((found) => found !== undefined);
  }
  if (typeof node !== 'object' || node === null) {
    return undefined;
  }
  const record = node as Record<string, unknown>;
  const own = record[key];
  if (typeof own === 'string' && !/^\w+\.\w+$/.test(own)) {
    return own;
  }
  return Object.values(record)
    .map((value) => expressionOf(value, key))
    .find((found) => found !== undefined);
}

test('the rollup last-read expression returns a millisecond timestamp', async () => {
  const expression = expressionOf(RESOURCES, 'LastReadAt');
  expect(
    await rows(
      `SELECT toTypeName(${expression}) AS type FROM (SELECT toDateTime('2026-12-09 08:00:00') AS event_time)`,
    ),
  ).toEqual([{ type: 'DateTime64(3)' }]);
});
