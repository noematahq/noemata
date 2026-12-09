import { afterAll, describe, expect, it } from 'vitest';
import { TimeUnit, int32, timestamp, utf8 } from '@uwdata/flechette';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestConnection } from '../testing/test_client.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3, 4],
    a: ['GET /api/x', "it's (a) *test*!", 'user@example.com', 'ünïcode ~ 100%'],
    t: [
      Date.UTC(2026, 7, 30, 12, 5),
      Date.UTC(1970, 0, 1),
      Date.UTC(2100, 11, 31, 0, 0, 59, 999),
      Date.UTC(2024, 2, 1),
    ],
  },
  { types: { id: int32(), a: utf8(), t: timestamp(TimeUnit.MILLISECOND, 'UTC') } },
);
const tables = new Map([['ext', data]]);

const STATEMENTS: readonly { name: string; sql: string }[] = [
  { name: 'a filter and a sort', sql: 'SELECT id, a FROM ext WHERE id > 1 ORDER BY id DESC' },
  {
    name: 'an interval with a negative count, added',
    sql: 'SELECT id, t + INTERVAL -1 DAY AS x FROM ext ORDER BY id',
  },
  {
    name: 'an interval with a negative count, subtracted',
    sql: 'SELECT id, t - INTERVAL -2 HOUR AS x FROM ext ORDER BY id',
  },
  {
    name: 'the expansion of iso_timestamp',
    sql: "SELECT id, concat(substring(formatDateTime(toDateTime64(t, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z') AS x FROM ext ORDER BY id",
  },
  {
    name: 'the expansion of encode_route_segment',
    sql: "SELECT id, replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(encodeURLComponent(a), '%21', '!'), '%27', '\\''), '%28', '('), '%29', ')'), '%2A', '*'), '%40', '@') AS x FROM ext ORDER BY id",
  },
  {
    name: 'the expansion of sha256_hex',
    sql: 'SELECT id, lower(hex(SHA256(a))) AS x FROM ext ORDER BY id',
  },
];

/** How a statement reaches the planner: as one text leaf, or as the nodes of its parse. */
const FORMS: readonly { form: string; node: (sql: string) => QueryNode }[] = [
  { form: 'a text leaf', node: (sql) => q.uncached.syntax.statement(sql) },
  { form: 'parsed nodes', node: (sql) => clickhouseDialect.parseOrThrow(q.uncached, sql) },
];

function fields(table: Table) {
  return table
    .toArrow()
    .schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable }));
}

describe('statement text that the engine plans matches ClickHouse', () => {
  const controller = new AbortController();
  afterAll(() => {
    controller.abort();
  });

  it.each(
    STATEMENTS.flatMap(({ name, sql }) =>
      FORMS.map(({ form, node }) => ({ name, sql, form, node })),
    ),
  )('$name, as $form', async ({ sql, node }) => {
    const { plan, parameters } = planInMemoryQuery(
      node(sql),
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
    expect({ rows: local.toRecords(), fields: fields(local) }).toEqual({
      rows: remote.toRecords(),
      fields: fields(remote),
    });
  });
});
