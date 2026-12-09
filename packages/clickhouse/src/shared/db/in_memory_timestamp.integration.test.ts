import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TimeUnit, timestamp, Table as ArrowTable } from '@uwdata/flechette';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const at = (year: number, month: number, day: number, ms = 0) =>
  Date.UTC(year, month - 1, day) + ms;

const buckets = Table.fromArrays(
  {
    id: [1, 2, 3, 4],
    bucket: [
      at(2026, 8, 30, 12 * 3_600_000 + 5 * 60_000),
      at(1970, 1, 1),
      at(2100, 12, 31, 59_999),
      null,
    ],
  },
  { types: { bucket: timestamp(TimeUnit.MILLISECOND, 'UTC') } },
);

describe('epoch_millis and iso_timestamp values match ClickHouse', () => {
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
    { name: 'epoch_millis(bucket)', node: q.uncached.epochMillis(q.uncached.ident('bucket')) },
    { name: 'iso_timestamp(bucket)', node: q.uncached.isoTimestamp(q.uncached.ident('bucket')) },
    {
      name: 'from_epoch_millis(epoch_millis(bucket))',
      node: q.uncached.fromEpochMillis(q.uncached.epochMillis(q.uncached.ident('bucket'))),
    },
    {
      name: 'iso_timestamp(from_epoch_millis(epoch_millis(bucket)))',
      node: q.uncached.isoTimestamp(
        q.uncached.fromEpochMillis(q.uncached.epochMillis(q.uncached.ident('bucket'))),
      ),
    },
  ])('$name plans locally and matches the remote result', async ({ node }) => {
    const query = structuredQueryToNode({
      from: q.uncached.ident('ext'),
      select: [
        aliasedSelectItem<never, QueryExpressionNode>('id', q.uncached.ident('id')),
        aliasedSelectItem<never, QueryExpressionNode>('result', node),
      ],
      order_by: { by: { id: 'asc' } },
    });
    const tables = new Map([['ext', buckets]]);
    const { plan, parameters } = planInMemoryQuery(
      query,
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const sql = clickhouseDialect.render(query).sql;
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', buckets)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });

  // The `epoch_millis` and `from_epoch_millis` macros reduce to
  // `toUnixTimestamp64Milli(toDateTime64(...))` and
  // `fromUnixTimestamp64Milli(...)`, and the CH dialect recognizes those
  // function names in the planner, so authored SQL that names them also
  // plans locally over a temporal cell.
  it.each([
    "SELECT id, toUnixTimestamp64Milli(toDateTime64(bucket, 3, 'UTC')) AS result FROM ext ORDER BY id",
    "SELECT id, fromUnixTimestamp64Milli(toUnixTimestamp64Milli(bucket), 'UTC') AS result FROM ext ORDER BY id",
  ])('authored %s plans locally', async (sql) => {
    const tables = new Map([['ext', buckets]]);
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', buckets)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });
});

/**
 * Floats a `CAST(... AS Int64)` truncates, saturates, or keeps exactly, in a
 * non-nullable column: the cast has no null slot and plans only over one.
 */
const floats = (f: number[]) => {
  const arrow = Table.fromArrays({ id: f.map((_, index) => index + 1), f }).toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({ ...field, nullable: false })),
      },
      arrow.children,
    ),
  );
};

describe('CAST(<float> AS Int64) matches ClickHouse', () => {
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
    {
      // ClickHouse converts a float at or above 2^63 by the server's CPU, so none is here.
      sql: 'SELECT id, CAST(f AS Int64) AS result FROM ext ORDER BY id',
      f: [1.9, -1.9, 0.5, -0.5, -1e19, 1.5e18],
    },
    {
      // A temporal cell is a JS number, so a moment past 2^53 milliseconds
      // (far beyond the `DateTime64` range) loses precision on the local path.
      sql: "SELECT id, toUnixTimestamp64Milli(fromUnixTimestamp64Milli(toInt64(f), 'UTC')) AS result FROM ext ORDER BY id",
      f: [1.9, -1.9, 0.5, -0.5, 1.5e15, -1.5e15],
    },
  ])('$sql plans locally and matches the remote result', async ({ sql, f }) => {
    const table = floats(f);
    const tables = new Map([['ext', table]]);
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', table)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });
});
