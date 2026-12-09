import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  describeInMemoryPlanWork,
  describeStatementPlanWork,
} from '@noemata/sql/plan/in_memory_plan_work.ts';
import { planInMemory, planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { inMemoryPlanCells } from './in_memory_plan_cells.ts';

const spans = Table.fromArrays({
  service: Array.from({ length: 100 }, (_, row) => `service-${row % 4}`),
  span: Array.from({ length: 100 }, (_, row) => `span-${row % 9}`),
  duration: Array.from({ length: 100 }, (_, row) => row),
  status: Array.from({ length: 100 }, (_, row) => (row % 10 === 0 ? 'error' : 'ok')),
  trace: Array.from({ length: 100 }, (_, row) => `trace-${row}`),
});
const services = Table.fromArrays({ name: ['service-0', 'service-1'], team: ['a', 'b'] });
const tables = new Map([
  ['spans', spans],
  ['services', services],
]);

/** The cells of `sql`'s plan specialised and bound to the columns it reads. */
function cells(sql: string): number {
  const { plan } = planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    testDialect,
  );
  if (!('in_memory' in plan)) {
    throw new Error(`expected an in-memory plan, got remote: ${plan.remote.reason}`);
  }
  return inMemoryPlanCells(describeInMemoryPlanWork(plan.in_memory), tables);
}

/** The cells of `sql`'s statement plan, which counts every input column. */
function statementCells(sql: string): number {
  const { plan } = planInMemory(testDialect.parseOrThrow(q.uncached, sql), {}, testDialect);
  if (!('statement' in plan)) {
    throw new Error(`expected a statement plan, got remote: ${plan.remote.reason}`);
  }
  return inMemoryPlanCells(describeStatementPlanWork(plan.statement), tables);
}

describe('inMemoryPlanCells of a statement plan', () => {
  it('counts every input column of the rows a query touches', () => {
    expect({
      filter: statementCells("SELECT service FROM spans WHERE status = 'error'"),
      columns: statementCells('SELECT service, span FROM spans'),
      subquery: statementCells('SELECT a FROM (SELECT service AS a, span FROM spans)'),
      limit: statementCells('SELECT service FROM spans LIMIT 10'),
      join: statementCells(
        'SELECT s.service, t.team FROM spans AS s INNER JOIN services AS t ON s.service = t.name',
      ),
    }).toEqual({ filter: 500, columns: 0, subquery: 0, limit: 50, join: 500 + 4 });
  });
});

describe('inMemoryPlanCells of a bound plan', () => {
  it('counts rows times the columns a query reads', () => {
    expect({
      filter: cells("SELECT service FROM spans WHERE status = 'error'"),
      sort: cells('SELECT service, span FROM spans ORDER BY duration DESC'),
      aggregate: cells('SELECT service, count(*) AS n FROM spans GROUP BY service'),
    }).toEqual({ filter: 200, sort: 300, aggregate: 100 });
  });

  it('counts no cells for a query that only selects columns', () => {
    expect({
      columns: cells('SELECT service, span FROM spans'),
      star: cells('SELECT * FROM spans'),
      subquery: cells('SELECT a FROM (SELECT service AS a, span FROM spans)'),
    }).toEqual({ columns: 0, star: 0, subquery: 0 });
  });

  it('counts the rows a leading slice keeps', () => {
    expect({
      limit: cells('SELECT service FROM spans LIMIT 10'),
      offset: cells('SELECT * FROM spans LIMIT 10 OFFSET 95'),
      outer: cells('SELECT a FROM (SELECT service AS a FROM spans) LIMIT 10'),
      sorted: cells('SELECT service FROM spans ORDER BY duration LIMIT 10'),
    }).toEqual({ limit: 10, offset: 25, outer: 10, sorted: 200 });
  });

  it('counts the rows an outer query touches over a subquery that only selects columns', () => {
    expect(cells('SELECT * FROM (SELECT service AS a FROM spans) ORDER BY a')).toBe(100);
  });

  it('counts every column of a query that selects them all', () => {
    expect(cells("SELECT * FROM spans WHERE status = 'error'")).toBe(500);
  });

  it('counts the input of a subquery', () => {
    expect(
      cells(
        "SELECT n FROM (SELECT service, count(*) AS n FROM spans WHERE status = 'ok' GROUP BY service)",
      ),
    ).toBe(200);
  });

  it('counts the columns of both join sides that the statement names', () => {
    expect(
      cells(
        'SELECT s.service, t.team FROM spans AS s INNER JOIN services AS t ON s.service = t.name',
      ),
    ).toBe(100 + 4);
  });

  it('counts the rows of a join side that only selects columns', () => {
    expect(
      cells(
        'SELECT s.a, t.team FROM (SELECT service AS a FROM spans) AS s INNER JOIN services AS t ON s.a = t.name',
      ),
    ).toBe(100 + 4);
  });
});
