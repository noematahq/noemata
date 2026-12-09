import { afterAll, describe, expect, it } from 'vitest';
import { TimeUnit, timestamp } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestConnection } from '../testing/test_client.ts';
import { isChDBEngine } from '../testing/test_engine.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);
const controller = new AbortController();
afterAll(() => controller.abort());
const dates = [
  null,
  -1,
  -999,
  -1001,
  0,
  ...[
    '1969-02-28T23:59:59.999Z',
    '1968-02-29T23:59:59.999Z',
    '1969-04-30T23:59:59.999Z',
    '1968-02-28T23:59:59.999Z',
    '2024-01-31T12:34:56.789Z',
    '2024-02-29T12:34:56.789Z',
    '2024-03-09T07:30:00Z',
    '2024-03-10T07:30:00Z',
    '2024-03-30T01:30:00Z',
    '2024-03-31T00:30:00Z',
    '2024-03-31T01:30:00Z',
    '2024-03-31T12:00:00Z',
    '2024-10-26T00:30:00Z',
    '2024-10-27T00:30:00Z',
    '2024-10-27T01:30:00Z',
    '2024-11-02T05:30:00Z',
    '2024-11-03T05:30:00Z',
    '2024-11-03T06:30:00Z',
  ].map(Date.parse),
];

async function check(sql: string, input: Table) {
  const tables = new Map([['ext', input]]);
  const { plan: planned, parameters } = planInMemoryQuery(
    dialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    dialect,
  );
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  const local = executeInMemoryPlan(planned.in_memory, tables, { parameters, program: null });
  const remote = await executeWithExternalTables(
    { query: `${sql} SETTINGS session_timezone='UTC'`, signal: controller.signal },
    [dataTableToClickHouseExternal('ext', input)],
    createTestConnection(),
    { text: sql, executed: sql },
    { work: { kind: 'panel' } },
  );
  expect(local.toRecords()).toEqual(remote.toRecords());
  expect(inMemorySchemas(new Map([['result', local]]))).toEqual(
    inMemorySchemas(new Map([['result', remote]])),
  );
}

describe.each(['UTC'])('intervals in %s', (timezone) => {
  const input = Table.fromArrays(
    { t: dates },
    { types: { t: timestamp(TimeUnit.MILLISECOND, timezone) } },
  );
  it.each([
    't + INTERVAL 1 SECOND',
    't - INTERVAL 2 MINUTE',
    'INTERVAL 3 HOUR + t',
    't + INTERVAL 1 DAY',
    't - INTERVAL 1 DAY',
    't + INTERVAL 0 DAY',
    't + INTERVAL 1 MONTH',
    't - INTERVAL 1 MONTH',
    't + INTERVAL 1 YEAR',
    'max(t + INTERVAL 1 DAY)',
    'CASE WHEN t IS NOT NULL THEN t + INTERVAL 1 DAY ELSE t END',
  ])('%s', (expression) => check(`SELECT ${expression} AS value FROM ext`, input));
});

it.each([
  'fromUnixTimestamp64Milli(1720000000000) - INTERVAL 1 DAY',
  "fromUnixTimestamp64Milli(1720000000000, 'UTC') + INTERVAL 1 MONTH",
])('converts then shifts: %s', (expression) =>
  check(`SELECT ${expression} AS value FROM ext`, Table.fromArrays({ n: [1, 2] })),
);

// The in-process oracle is 26.5; its date lookup bounds differ from the pinned 26.8 server.
describe.skipIf(isChDBEngine())('pinned-server calendar boundaries', () => {
  const input = Table.fromArrays(
    {
      t: [
        -62167392000123, -62167219200001, -62167219200000, -2208988800000, -1, 10413791999000,
        253402300799999, 253402560001234,
      ],
    },
    { types: { t: timestamp(TimeUnit.MILLISECOND, 'UTC') } },
  );
  it.each([
    't - INTERVAL 1 DAY',
    't + INTERVAL 1 DAY',
    't + INTERVAL 1 MONTH',
    't - INTERVAL 1 YEAR',
    't - INTERVAL 10000000 DAY',
    't + INTERVAL 10000000 DAY',
    't - INTERVAL 10000000 MONTH',
    't + INTERVAL 10000000 MONTH',
    't + INTERVAL 10000000 YEAR',
  ])('%s', (expression) => check(`SELECT ${expression} AS value FROM ext`, input));
});

it('shifts a non-UTC column after explicit normalization to UTC', () =>
  check(
    "SELECT toDateTime64(t, 3, 'UTC') + INTERVAL 1 DAY AS value FROM ext",
    Table.fromArrays(
      { t: dates },
      { types: { t: timestamp(TimeUnit.MILLISECOND, 'Europe/Amsterdam') } },
    ),
  ));
