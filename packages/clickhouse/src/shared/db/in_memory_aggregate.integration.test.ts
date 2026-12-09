import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float32, float64, int32, int64 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3, 4],
    f: [1.5, null, 3.5, 3.5],
    n: [1, null, 3, 3],
    wide: [9007199254740993n, null, 0n, 0n],
    text: ['a', null, 'b', 'b'],
    d: [-0, 0, -0, -0],
    nd: [-0, null, 0, null],
    nanv: [NaN, 1, NaN, 0 / 0],
  },
  {
    types: {
      f: float32(),
      id: int32(),
      n: int32(),
      wide: int64(),
      d: float64(),
      nd: float64(),
      nanv: float64(),
    },
  },
);
const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);

describe('grouping values and types match ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  it.each([
    'SELECT count(*) AS total, count(n) AS present FROM ext',
    'SELECT count(*) AS n FROM ext WHERE id > 100',
    'SELECT count(*) AS n FROM ext HAVING count(*) > 1',
    'SELECT count(*) AS n FROM ext WHERE id > 100 HAVING count(*) > 0',
    'SELECT n, count(*) AS total FROM ext GROUP BY n ORDER BY total DESC',
    'SELECT n, count(*) AS total FROM ext WHERE id > 100 GROUP BY n',
    'SELECT text, count(n) AS total FROM ext GROUP BY text HAVING count(n) > 0 ORDER BY total DESC',
    "SELECT CASE WHEN n > 1 THEN 'high' ELSE 'low' END AS bucket, count(*) AS total FROM ext GROUP BY CASE WHEN n > 1 THEN 'high' ELSE 'low' END ORDER BY total DESC",
    'SELECT n FROM ext GROUP BY n HAVING count(*) > 0 ORDER BY count(n) DESC',
    'SELECT count(*) AS total FROM ext HAVING total > 1',
    "SELECT CASE WHEN count(*) > 1 THEN 'many' ELSE 'one' END AS label FROM ext",
    'SELECT n, wide, count(*) AS total FROM ext GROUP BY n, wide',
    'SELECT d, count(*) AS total FROM ext GROUP BY d',
    'SELECT nd, count(*) AS total FROM ext GROUP BY nd',
    'SELECT nanv, count(*) AS total FROM ext GROUP BY nanv',
    'SELECT text, nd, count(*) AS total FROM ext GROUP BY text, nd',
    'SELECT count(DISTINCT n) AS ns, count(DISTINCT d) AS ds, countDistinct(text) AS ts FROM ext',
    'SELECT count(DISTINCT nd) AS nds, count(DISTINCT nanv) AS nans FROM ext',
    'SELECT d, count(DISTINCT text) AS t FROM ext GROUP BY d',
    'SELECT text, count(DISTINCT nd) AS nds FROM ext GROUP BY text',
    'SELECT count(DISTINCT n) AS ns FROM ext WHERE id > 100',
    'SELECT countIf(DISTINCT d, id > 1) AS a, count(DISTINCT d) FILTER (WHERE id > 1) AS b, countDistinctIf(d, id > 1) AS c, countIf(d, id > 1) AS plain FROM ext',
    'SELECT text, countIf(DISTINCT n, id > 1) AS a FROM ext GROUP BY text',
  ])('%s', async (sql) => {
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    const records = (table: Table) =>
      table
        .toRecords()
        .map((row) =>
          // JSON prints -0 as 0 and NaN as null, which would hide a wrong group key.
          JSON.stringify(row, (_key, value: unknown) =>
            typeof value === 'bigint'
              ? value.toString()
              : Object.is(value, -0)
                ? '-0'
                : Number.isNaN(value)
                  ? 'NaN'
                  : value,
          ),
        )
        .sort();
    expect(records(local)).toEqual(records(remote));
    expect(
      local.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable })),
    ).toEqual(
      remote.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable })),
    );
  });
});
