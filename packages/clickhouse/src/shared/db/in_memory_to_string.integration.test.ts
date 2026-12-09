import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bool, float64, int32, int64, uint64, uint8, Table as ArrowTable } from '@uwdata/flechette';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

// The doubles whose text differs between ClickHouse and `String(number)`
// (the exponent sign, negative zero, the special values) beside the ones
// that agree (the exponent thresholds at 1e21 and 1e-7, the shortest
// round-trip digits).
const floats = [
  1e21,
  1e100,
  1e-7,
  1e-300,
  5e-324,
  0.000001,
  0.0001,
  123456789012345680000,
  1e15,
  1e16,
  1e17,
  0.1 + 0.2,
  100,
  2.5,
  0.5,
  123456.789,
  1234567,
  12345678901234568,
  9007199254740992,
  -0,
  NaN,
  Infinity,
  -Infinity,
  -7.25,
  1.5e300,
  null,
];

/** Every column non-nullable except `f`, which carries a NULL reading. */
function input(): Table {
  const table = Table.fromArrays(
    {
      id: floats.map((_, index) => index + 1),
      f: floats,
      i: floats.map((_, index) => (index % 2 === 0 ? -index : index)),
      u8: floats.map((_, index) => index),
      big: floats.map((_, index) => (index === 0 ? 18446744073709551615n : BigInt(index))),
      signed: floats.map((_, index) => (index === 0 ? -9223372036854775808n : BigInt(-index))),
      b: floats.map((_, index) => index % 3 === 0),
    },
    {
      types: {
        id: int32(),
        f: float64(),
        i: int32(),
        u8: uint8(),
        big: uint64(),
        signed: int64(),
        b: bool(),
      },
    },
  );
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({ ...field, nullable: field.name === 'f' })),
      },
      arrow.children,
    ),
  );
}
const data = input();

/** A statement selecting `id` and one expression as `s`, built as a node so `toString` stays a call. */
function selecting(expression: QueryExpressionNode): QueryNode {
  return structuredQueryToNode({
    from: q.uncached.ident('ext'),
    select: [
      aliasedSelectItem<never, QueryExpressionNode>('id', q.uncached.ident('id')),
      aliasedSelectItem<never, QueryExpressionNode>('s', expression),
    ],
    order_by: { by: { id: 'asc' } },
  });
}

describe('toString matches ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  async function compare(node: QueryNode, sql: string) {
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      node,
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
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
    expect(local.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable }))).toEqual(
      remote.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable })),
    );
  }

  it.each([
    'SELECT id, CAST(i AS String) AS s FROM ext ORDER BY id',
    'SELECT id, toString(u8) AS s FROM ext ORDER BY id',
    'SELECT id, toString(big) AS s FROM ext ORDER BY id',
    'SELECT id, toString(signed) AS s FROM ext ORDER BY id',
    'SELECT id, toString(b) AS s FROM ext ORDER BY id',
    // ClickHouse types comparisons and `startsWith` as `UInt8` and prints them as 1 or 0.
    'SELECT id, toString(i > 3) AS s FROM ext ORDER BY id',
    'SELECT id, CAST(i > 3 AS String) AS s FROM ext ORDER BY id',
    "SELECT id, toString(startsWith(toString(i), '-')) AS s FROM ext ORDER BY id",
    'SELECT id, toString(NOT b) AS s, toString(b AND i > 3) AS t FROM ext ORDER BY id',
    'SELECT id, toString(f > 1) AS s FROM ext ORDER BY id',
    'SELECT id, toString(i / 4) AS s FROM ext ORDER BY id',
  ])('%s', async (sql) => {
    await compare(clickhouseDialect.parseOrThrow(q.uncached, sql), sql);
  });

  it.each([
    {
      name: 'toString(f), a nullable double',
      node: q.uncached.call('toString', [q.uncached.ident('f')]),
      sql: 'SELECT id, toString(f) AS s FROM ext ORDER BY id',
    },
    {
      name: 'the changes record body span over nullable doubles',
      node: q.uncached.call('concat', [
        q.uncached.string('from '),
        q.uncached.call('toString', [q.uncached.ident('f')]),
        q.uncached.string(' to '),
        q.uncached.call('toString', [
          q.uncached.binary(q.uncached.ident('f'), { multiply: {} }, q.uncached.number('2')),
        ]),
      ]),
      sql: "SELECT id, concat('from ', toString(f), ' to ', toString(f * 2)) AS s FROM ext ORDER BY id",
    },
  ])('$name', async ({ node, sql }) => {
    await compare(selecting(node), sql);
  });
});
