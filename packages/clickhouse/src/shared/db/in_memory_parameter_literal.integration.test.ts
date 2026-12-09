import { afterAll, describe, expect, it } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestConnection } from '../testing/test_client.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';
import { bindStatement } from './format.ts';

const data = Table.fromArrays({ id: [1, 2, 3] }, { types: { id: int32() } });
const tables = new Map([['ext', data]]);

/** Values of a `Float64` parameter, each of which the driver writes into the statement text as number text. */
const VALUES: readonly { name: string; w: unknown }[] = [
  { name: 'the number 2', w: 2 },
  { name: 'the text 2', w: '2' },
  { name: 'the number 2.5', w: 2.5 },
  { name: 'the text 2.5', w: '2.5' },
  { name: 'a negative integer', w: -3 },
  { name: 'zero', w: 0 },
  { name: 'negative zero', w: -0 },
  { name: 'an integer above 2^32', w: 5_000_000_000 },
  { name: 'an integer above 2^53', w: 2 ** 53 + 2 },
  { name: 'an exponent', w: 1e21 },
  { name: 'a bigint', w: 7n },
  { name: 'a bigint above 2^64', w: 2n ** 64n + 1n },
];

const FORMS = [
  'SELECT id, {w:Float64} AS c FROM ext ORDER BY id',
  'SELECT id, id + {w:Float64} AS c FROM ext ORDER BY id',
  'SELECT id, id * {w:Float64} AS c FROM ext ORDER BY id',
];

function fields(table: Table) {
  return table
    .toArrow()
    .schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable }));
}

describe('a parameter that the driver writes into the statement text has the type of that literal', () => {
  const controller = new AbortController();
  afterAll(() => {
    controller.abort();
  });

  /** The statement as the driver sends it, run on the database over the inline table. */
  async function remote(sql: string, parameters: Record<string, unknown>): Promise<Table> {
    const { executable } = bindStatement({ sql, parameters });
    return executeWithExternalTables(
      {
        query: executable.sql,
        ...(executable.parameters === undefined ? {} : { query_params: executable.parameters }),
        signal: controller.signal,
      },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: executable.sql },
      { work: { kind: 'panel' } },
    );
  }

  /** The result in memory, or `null` for a statement that the engine leaves to the database. */
  function local(sql: string, parameters: Record<string, unknown>): Table | null {
    const { plan, parameters: values } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      parameters,
      clickhouseDialect,
    );
    return isInMemoryPlan(plan)
      ? executeInMemoryPlan(plan.in_memory, tables, { parameters: values, program: null })
      : null;
  }

  it.each(VALUES.flatMap(({ name, w }) => FORMS.map((sql) => ({ name, w, sql }))))(
    '$sql with $name',
    async ({ w, sql }) => {
      const database = await remote(sql, { w });
      const memory = local(sql, { w });
      // A statement that the engine refuses runs on the database, so its result is the database's.
      const served = memory ?? database;
      expect({ rows: served.toRecords(), fields: fields(served) }).toEqual({
        rows: database.toRecords(),
        fields: fields(database),
      });
    },
  );

  it('plans each of these statements in memory', () => {
    expect(
      VALUES.flatMap(({ name, w }) =>
        FORMS.filter((sql) => local(sql, { w }) === null).map((sql) => `${sql} with ${name}`),
      ),
    ).toEqual([]);
  });
});
