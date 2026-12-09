import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bool,
  float32,
  int32,
  int64,
  TimeUnit,
  timestamp,
  Table as ArrowTable,
} from '@uwdata/flechette';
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

// Each group has at most one distinct non-null value for ANY; ClickHouse can visit rows in any order.
const input = Table.fromArrays(
  {
    k: ['a', 'a', 'a', 'b', 'c'],
    v: [null, 7, 7, null, -3],
    s: [null, 'version', 'version', null, 'other'],
    wide: [null, 9007199254740993n, 9007199254740993n, null, -1n],
    f: [null, 1.5, 1.5, null, -2.5],
    b: [null, true, true, null, false],
    t: [null, 1700000000123, 1700000000123, null, 1700000000456],
    p: [null, 1, 0, 0, -1],
    required: [2, 4, 6, 8, 10],
  },
  {
    types: {
      v: int32(),
      wide: int64(),
      f: float32(),
      b: bool(),
      t: timestamp(TimeUnit.MILLISECOND, 'UTC'),
      p: int32(),
      required: int32(),
    },
  },
);
const arrow = input.toArrow();
const data = Table.fromArrow(
  new ArrowTable(
    {
      ...arrow.schema,
      fields: arrow.schema.fields.map((field) =>
        field.name === 'required' || field.name === 'k' ? { ...field, nullable: false } : field,
      ),
    },
    arrow.children,
  ),
);

const queries = [
  'SELECT k, any(toInt64(coalesce(v, 0))) AS wide, any(v > 0) AS flag, any(CASE WHEN v > 0 THEN v ELSE NULL END) AS chosen FROM ext WHERE v IS NOT NULL GROUP BY k ORDER BY k',
  'SELECT k, any(toFloat64(v)) AS nullable_float, any(CAST(v AS Float64)) AS required_float FROM ext WHERE v IS NOT NULL GROUP BY k ORDER BY k',
  'SELECT toInt64(CAST(required AS Float64)) AS signed, toFloat64(toInt64(required)) AS widened FROM ext ORDER BY required',

  "SELECT k, any(v) AS n, any(s) AS text, any(wide) AS w, any(f) AS ratio, any(b) AS flag, any(toDateTime64(t, 3, 'UTC')) AS time FROM ext GROUP BY k ORDER BY k",
  "SELECT k, toFloat64(any(v)) AS n, concat(k, ': ', any(s)) AS action FROM ext GROUP BY k ORDER BY k",
  "SELECT any(v) AS n, any(required) AS r, any(s) AS text, any(toDateTime64(t, 3, 'UTC')) AS time, count(*) AS c FROM ext WHERE required < 0",
  'SELECT k, anyIf(s, p > 0) AS text, anyIf(s, p < 0) AS other FROM ext GROUP BY k ORDER BY k',
  'SELECT k, sum(required) FILTER (WHERE p > 0) AS yes, sum(required) FILTER (WHERE p < 0) AS no, count(*) AS total FROM ext GROUP BY k ORDER BY k',
  'SELECT k, count(*) FILTER (WHERE p != 0) AS c, count(v) FILTER (WHERE p != 0) AS n, sum(v) FILTER (WHERE p != 0) AS s, max(v) FILTER (WHERE p != 0) AS m FROM ext GROUP BY k ORDER BY k',
  "SELECT k, max(required) FILTER (WHERE p > 0) AS m, min(toDateTime64(t, 3, 'UTC')) FILTER (WHERE p > 0) AS time FROM ext GROUP BY k ORDER BY k",
  'SELECT count(*) FILTER (WHERE p != 0) AS c FROM ext',
  'SELECT count(*) FILTER (WHERE NULL) AS c, sum(required) FILTER (WHERE NULL) AS s, max(required) FILTER (WHERE NULL) AS m FROM ext',
  'SELECT k, count(*) AS total FROM ext GROUP BY k HAVING count(*) FILTER (WHERE p > 0) > 0 ORDER BY sum(required) FILTER (WHERE p > 0)',
  'SELECT k, sumIf(required, p > 0) AS s, maxIf(required, p > 0) AS m, countIf(p > 0) AS c FROM ext GROUP BY k ORDER BY k',
  'SELECT sum(required) FILTER (WHERE 0) AS s, max(required) FILTER (WHERE 0) AS m, count(*) FILTER (WHERE 0) AS c, any(required) FILTER (WHERE 0) AS a FROM ext',
  'SELECT sum(v) FILTER (WHERE 0) AS s, max(v) FILTER (WHERE 0) AS m, count(v) FILTER (WHERE 0) AS c, any(v) FILTER (WHERE 0) AS a FROM ext',
  'SELECT count(*) FILTER (WHERE p != 0) AS c, sum(required) FILTER (WHERE p != 0) AS s FROM ext WHERE required < 0',
];

describe.each([0, 1] as const)('aggregate values and types with null-for-empty=%s', (setting) => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  const dialect = new ClickHouseDialect({
    ...CLICKHOUSE_PINNED_SETTINGS,
    aggregate_functions_null_for_empty: setting,
  });
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  it.each([
    'any(toInt64(1 / (required - 4)))',
    'any(toFloat64(toInt64(1 / (required - 4))))',
    'any(CAST(CASE WHEN required = 2 THEN 7 ELSE v END AS Float64))',
    'any(CAST(v AS Float64)) FILTER (WHERE v IS NOT NULL)',
    'sum(toInt64(1 / (required - 4))) FILTER (WHERE required != 4)',
  ])('evaluates excluded aggregate arguments: %s', async (expression) => {
    const sql = `SELECT ${expression} AS result FROM ext`;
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
    expect(() =>
      executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null }),
    ).toThrow();
    // A server built with the embedded compiler JIT-compiles an expression after
    // `min_count_to_compile_expression` runs, and the compiled `toInt64` returns
    // INT64_MAX for inf instead of throwing. The in-memory engine models the interpreter.
    await expect(
      executeWithExternalTables(
        { query: `${sql} SETTINGS compile_expressions = 0`, signal: controller.signal },
        [dataTableToClickHouseExternal('ext', data)],
        createTestConnection(),
        { text: sql, executed: sql },
        { work: { kind: 'panel' } },
      ),
    ).rejects.toThrow();
  });

  it.each([
    ...queries.map((sql) => ({ sql, castKeepNullable: 0 })),
    {
      sql: 'SELECT toFloat64(v) AS nullable_float, CAST(v AS Float64) AS cast_float FROM ext ORDER BY required',
      castKeepNullable: 1,
    },
  ])('$sql (cast_keep_nullable=$castKeepNullable)', async ({ sql, castKeepNullable }) => {
    const tables = new Map([['ext', data]]);
    const queryDialect = dialect.withQuerySettings({ cast_keep_nullable: castKeepNullable });
    if (queryDialect === undefined) {
      throw new Error('Unsupported test settings');
    }
    const { plan, parameters } = planInMemoryQuery(
      queryDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      queryDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      {
        query: `${sql} SETTINGS aggregate_functions_null_for_empty = ${setting}, cast_keep_nullable = ${castKeepNullable}, session_timezone = 'UTC'`,
        signal: controller.signal,
      },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
    const schema = (table: Table) =>
      table.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable }));
    expect(schema(local)).toEqual(schema(remote));
  });
});
