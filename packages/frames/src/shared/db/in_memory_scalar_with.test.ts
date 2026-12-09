import { describe, expect, it, vi } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

const input = Table.fromArrays({ v: [1, 2, 3] }, { types: { v: int32() } });
const tables = new Map([['ext', input]]);
function planned(sql: string, settings: Record<string, unknown> = {}) {
  const dialect = testDialect.withQuerySettings(settings);
  if (dialect === undefined) {
    throw new Error('unsupported settings');
  }
  return planInMemoryQuery(
    dialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    dialect,
  );
}
function plan(sql: string, settings: Record<string, unknown> = {}) {
  return planned(sql, settings).plan;
}

it.each([
  'WITH x AS x SELECT x FROM ext',
  'WITH y AS x, x AS y SELECT x FROM ext',
  'WITH 1 AS x, 2 AS x SELECT x FROM ext',
  'WITH 1 AS v SELECT v FROM ext',
  'WITH v + 1 AS v SELECT v FROM ext',
  'WITH 1 AS x SELECT x + 1 AS x FROM ext',
  'WITH 1 AS x SELECT * FROM (SELECT x + 1 AS x FROM ext)',
  'WITH (SELECT v FROM ext) AS x SELECT x FROM ext',
  'WITH ext AS (SELECT v FROM ext) SELECT v FROM ext',
  'WITH rand() AS x SELECT x FROM ext',
  'WITH sum(toInt64(1 / 0)) AS bad SELECT bad FROM ext WHERE false',
  'WITH toInt64(1 / 0) AS bad SELECT bad FROM ext WHERE false',
  'WITH toInt64(1 / 0) AS bad SELECT CASE WHEN v > 0 THEN 7 ELSE bad END AS r FROM ext',
  'WITH v + toInt64(1 / 0) AS bad SELECT bad FROM ext WHERE false',
  // ClickHouse returns a star column named like a binding of the same select
  // as `ext.v` or `s.v`.
  'WITH 1 AS v SELECT * FROM ext',
  'WITH 1 AS v SELECT * FROM (SELECT v FROM ext) AS s',
])('refuses unsupported binding semantics: %s', (sql) => {
  expect(isInMemoryPlan(plan(sql))).toBe(false);
});

it('does not inherit bindings when global WITH is disabled', () => {
  expect(
    isInMemoryPlan(
      plan('WITH 1 AS x SELECT * FROM (SELECT x AS value FROM ext)', {
        enable_global_with_statement: 0,
      }),
    ),
  ).toBe(false);
});

it.each([
  ['WITH 1 AS v SELECT * FROM (SELECT v FROM ext)', [{ v: 1 }, { v: 2 }, { v: 3 }]],
  [
    'WITH 1 AS v, v + 10 AS w SELECT * FROM (SELECT w FROM ext)',
    [{ w: 11n }, { w: 12n }, { w: 13n }],
  ],
  ['WITH 1 AS v SELECT * FROM (SELECT v FROM ext) WHERE v = 1', [{ v: 1 }, { v: 2 }, { v: 3 }]],
  // The shape a view compiles a query over a context table to.
  [
    'WITH sum(missing) AS v SELECT * FROM (SELECT v FROM ext ORDER BY v DESC LIMIT 2)',
    [{ v: 3 }, { v: 2 }],
  ],
])('reads the source column for an inherited binding of the same name: %s', (sql, rows) => {
  const { plan: result, parameters } = planned(sql);
  if (!isInMemoryPlan(result)) {
    throw new Error(result.remote.reason);
  }
  expect(
    executeInMemoryPlan(result.in_memory, tables, { parameters, program: null }).toRecords(),
  ).toEqual(rows);
});

it('does not evaluate unused fallible bindings', () => {
  const { plan: result, parameters } = planned('WITH toInt64(1 / 0) AS unused SELECT v FROM ext');
  if (!isInMemoryPlan(result)) {
    throw new Error(result.remote.reason);
  }
  expect(
    executeInMemoryPlan(result.in_memory, tables, { parameters, program: null }).toRecords(),
  ).toEqual(input.toRecords());
});

// A tree expansion would contain 2^24 copies of v, despite only 25 authored bindings.
describe.each(['x24 AS value', 'sum(x24) AS value'])('dependent binding DAG: %s', (projection) => {
  it('bounds planning, binding, and execution by shared expressions', () => {
    const bindings = [
      'v AS x0',
      ...Array.from({ length: 24 }, (_, i) => `x${i} + x${i} AS x${i + 1}`),
    ];
    const { plan: result, parameters } = planned(
      `WITH ${bindings.join(', ')} SELECT ${projection} FROM ext`,
    );
    if (!isInMemoryPlan(result)) {
      throw new Error(result.remote.reason);
    }
    const seen = new Set<object>();
    function visit(value: unknown): void {
      if (value === null || typeof value !== 'object' || seen.has(value)) {
        return;
      }
      seen.add(value);
      Object.values(value).forEach(visit);
    }
    visit(result.in_memory);
    expect(seen.size).toBeLessThan(400);
    const reads = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
    const copies = vi.spyOn(input, 'take');
    expect(
      executeInMemoryPlan(result.in_memory, tables, { parameters, program: null }).toRecords(),
    ).toEqual(
      projection.startsWith('sum')
        ? [{ value: 6n * (1n << 24n) }]
        : [1, 2, 3].map((v) => ({ value: BigInt(v) * (1n << 24n) })),
    );
    expect(reads.mock.calls.map(([row]) => row)).toEqual([0, 1, 2]);
    expect(copies).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

it('lets another dialect preserve lazy constant errors', () => {
  const support = vi.spyOn(testDialect.inMemoryTypeRules, 'scalarBinding').mockReturnValue(true);
  try {
    const { plan: result, parameters } = planned(
      'WITH toInt64(1 / 0) AS bad SELECT bad FROM ext WHERE false',
    );
    if (!isInMemoryPlan(result)) {
      throw new Error(result.remote.reason);
    }
    expect(
      executeInMemoryPlan(result.in_memory, tables, { parameters, program: null }).numRows,
    ).toBe(0);
  } finally {
    support.mockRestore();
  }
});

it('bounds dependency nesting before execution', () => {
  const bindings = ['1 AS x0', ...Array.from({ length: 70 }, (_, i) => `x${i} AS x${i + 1}`)];
  expect(isInMemoryPlan(plan(`WITH ${bindings.join(', ')} SELECT x70 FROM ext`))).toBe(false);
});
