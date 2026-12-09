import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float32, float64, int32, int64, uint64 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const findings = Table.fromArrays(
  {
    service: ['a', 'a', 'b', null, 'c'],
    change_type: ['spike', 'dip', 'step', null, 'spike'],
    boundary: [1000, 1400, 1200, 1300, 400],
  },
  { types: { boundary: float64() } },
);
const prior = Table.fromArrays(
  { service: ['a', null, 'old', 'keep'], cursor: [1000, 900, 100, 800] },
  { types: { cursor: float64() } },
);
const numeric = Table.fromArrays(
  {
    n: [1, null, 3, 4],
    f: [1.5, 2.5, null, 4.5],
    wide: [9007199254740993n, 9223372036854775807n, null, 0n],
    unsigned: [18446744073709551615n, 0n, 1n, null],
    special: [Number.NaN, -Infinity, Infinity, null],
    text: ['𐀀', '\uE000', null, 'a'],
  },
  {
    types: { n: int32(), f: float32(), wide: int64(), unsigned: uint64(), special: float64() },
  },
);
const tables = new Map([
  ['f', findings],
  ['p', prior],
  ['t', numeric],
]);
const unrecorded =
  "SELECT f.service AS service, f.boundary AS boundary FROM f LEFT JOIN p ON f.service IS NOT DISTINCT FROM p.service WHERE p.cursor IS NULL OR f.boundary >= p.cursor + CASE WHEN f.change_type IN ('spike', 'dip') THEN 300 ELSE 500 END";
const latest = `SELECT service, MAX(boundary) AS cursor FROM (${unrecorded}) GROUP BY service`;
const advanced = `SELECT COALESCE(n.service, p.service) AS service, CASE WHEN n.cursor IS NOT NULL THEN n.cursor ELSE p.cursor END AS cursor FROM (${latest}) AS n FULL JOIN p ON n.service IS NOT DISTINCT FROM p.service WHERE CASE WHEN n.cursor IS NOT NULL THEN n.cursor ELSE p.cursor END >= 500`;

describe.each([
  { nullForEmpty: 0, nullIn: 0 },
  { nullForEmpty: 1, nullIn: 0 },
  { nullForEmpty: 0, nullIn: 1 },
  { nullForEmpty: 1, nullIn: 1 },
])('cursor query operations match ClickHouse with settings=%j', ({ nullForEmpty, nullIn }) => {
  const settings = {
    join_default_strictness: 'ALL',
    join_use_nulls: 1,
    transform_null_in: nullIn,
    aggregate_functions_null_for_empty: nullForEmpty,
  };
  const dialect = new ClickHouseDialect(settings);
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
    "SELECT change_type IN ('spike', 'dip') AS positive, change_type NOT IN ('spike', NULL) AS negative FROM f",
    'SELECT 1 IN (1, NULL) AS positive, 1 NOT IN (2, NULL) AS negative FROM t',
    'SELECT -1 IN (-1, 1) AS result FROM t',
    'SELECT n IN (NULL) AS positive, n NOT IN (NULL) AS negative FROM t',
    "SELECT service IN ('a') AS single, service NOT IN ('a') AS inverse FROM f",
    'SELECT unsigned IN (18446744073709551615, 0, NULL) AS result FROM t',
    'SELECT n IN (1, 3, NULL, 1) AS positive, n NOT IN (1, 3, NULL) AS negative FROM t',
    'SELECT wide IN (9007199254740993, 0, NULL) AS result FROM t',
    'SELECT n IN (4294967296, 3) AS wider, n IN (-1, NULL) AS negative FROM t',
    'SELECT unsigned IN (-1) AS negative, unsigned NOT IN (-1, NULL) AS inverse FROM t',
    'SELECT wide IN (18446744073709551615, 0) AS result FROM t',
    "SELECT text IN ('a', '', NULL) AS result FROM t",
    "SELECT service FROM f WHERE change_type IN ('spike', 'dip')",
    "SELECT service FROM f WHERE change_type NOT IN ('spike', NULL)",
    unrecorded,
    latest,
    advanced,
    'SELECT a.service AS lhs, b.service AS rhs FROM f AS a FULL JOIN f AS b ON a.service IS NOT DISTINCT FROM b.service',
    'SELECT a.service AS service FROM f AS a INNER JOIN f AS b ON a.service IS NOT DISTINCT FROM b.service AND a.boundary >= b.boundary',
    'SELECT service IS DISTINCT FROM NULL AS present FROM f',
    'SELECT wide IS NOT DISTINCT FROM wide AS same FROM t',
    'SELECT n + 300 AS sum, f + n AS mixed, wide + 1 AS signed, unsigned + 1 AS unsigned FROM t',
    'SELECT max(n) AS max_n, MAX(wide) AS max_wide, max(f) AS max_f, max(special) AS max_special, max(text) AS max_text FROM t',
    'SELECT max(n) AS max_n, max(wide) AS max_wide FROM t WHERE n > 100',
    'SELECT max(special) AS max_special FROM t WHERE n = 1',
    'SELECT max(n > 1) AS condition FROM t',
    'SELECT max(1) AS constant FROM t WHERE n > 100',
    "SELECT coalesce(n, 0) AS n, COALESCE(wide, 1) AS wide, CoAlEsCe(text, 'missing') AS text FROM t",
    'SELECT coalesce(1, wide) AS value FROM t',
    'SELECT IF(n > 1, 1, 0) AS result FROM t',
    'SELECT ISNULL(n) AS result FROM t',
    'SELECT max(true) AS result FROM t',
    'SELECT coalesce(n > 1, 0) AS result FROM t',
  ])('%s', async (sql) => {
    const { plan, parameters } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(structuredClone(plan.in_memory), tables, {
      parameters,
      program: null,
    });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal, clickhouse_settings: settings },
      [...tables].map(([name, table]) => dataTableToClickHouseExternal(name, table)),
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    const records = (table: Table) =>
      table
        .toRecords()
        .map((row) =>
          JSON.stringify(row, (_key, value: unknown) =>
            typeof value === 'bigint'
              ? `${value}n`
              : typeof value === 'number' && !Number.isFinite(value)
                ? String(value)
                : value,
          ),
        )
        .sort();
    expect({ rows: records(local), fields: local.toArrow().schema.fields }).toEqual({
      rows: records(remote),
      fields: remote.toArrow().schema.fields,
    });
  });
});
