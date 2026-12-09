import { describe, expect, it } from 'vitest';
import { float64, int32, list, utf8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

function table(values: { id: number[]; tags: (string[] | null)[]; h: (number[] | null)[] }) {
  return Table.fromArrays(values, {
    types: { id: int32(), tags: list(utf8()), h: list(float64()) },
  });
}

const data = table({
  id: [1, 2, 3, 4],
  tags: [['a', 'b'], [], null, ['c']],
  h: [[1.5, 2.5], null, [3], []],
});

function run(sql: string, input: Table, program: InMemoryPlanProgram | null = null) {
  const tables = new Map([['ext', input]]);
  const { plan, parameters } = planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    clickhouseDialect,
  );
  if (!isInMemoryPlan(plan)) {
    throw new Error(plan.remote.reason);
  }
  return executeInMemoryPlan(plan.in_memory, tables, { parameters, program });
}

describe('array join execution', () => {
  it('returns one row per element and drops rows with an empty or NULL list', () => {
    const result = run('SELECT id, arrayJoin(tags) AS tag FROM ext', data);
    expect({
      rows: result.toRecords(),
      fields: result.toArrow().schema.fields.map(({ name, nullable }) => ({ name, nullable })),
    }).toEqual({
      rows: [
        { id: 1, tag: 'a' },
        { id: 1, tag: 'b' },
        { id: 4, tag: 'c' },
      ],
      fields: [
        { name: 'id', nullable: true },
        { name: 'tag', nullable: true },
      ],
    });
  });

  it('reads the elements of a typed array cell', () => {
    expect(run('SELECT id, arrayJoin(h) AS v FROM ext', data).toRecords()).toEqual([
      { id: 1, v: 1.5 },
      { id: 1, v: 2.5 },
      { id: 3, v: 3 },
    ]);
  });

  it('returns no rows when no list has an element', () => {
    const empty = table({ id: [1, 2], tags: [[], null], h: [null, []] });
    expect(run('SELECT id, arrayJoin(tags) AS tag FROM ext', empty).numRows).toBe(0);
  });

  it('runs one plan over inputs with other lists', () => {
    const program = new InMemoryPlanProgram();
    const sql = "SELECT id, arrayJoin(tags) AS tag FROM ext WHERE has(tags, 'b')";
    const other = table({ id: [7], tags: [['b', 'b']], h: [null] });
    expect([run(sql, data, program).toRecords(), run(sql, other, program).toRecords()]).toEqual([
      [
        { id: 1, tag: 'a' },
        { id: 1, tag: 'b' },
      ],
      [
        { id: 7, tag: 'b' },
        { id: 7, tag: 'b' },
      ],
    ]);
  });
});
