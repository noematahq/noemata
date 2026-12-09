import { describe, expect, it, vi } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { InMemoryNullConversionError } from './in_memory_null_conversion_error.ts';
import { InMemoryConversionError } from './in_memory_conversion_error.ts';

function prepare(
  sql: string,
  input: Table,
  evaluation: 'before_filter' | 'after_filter' = 'before_filter',
  settings: Readonly<Record<string, unknown>> = {},
) {
  const tables = new Map([['t', input]]);
  const dialect = testDialect.withQuerySettings(settings);
  if (dialect === undefined) {
    throw new Error('Unsupported test settings');
  }
  const { plan: planned, parameters } = planInMemoryQuery(
    dialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    dialect,
  );
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  const plan = structuredClone(planned.in_memory);
  for (const operation of plan.operations) {
    if ('aggregate' in operation) {
      operation.aggregate.argument_evaluation = evaluation;
    }
  }
  return () => executeInMemoryPlan(plan, tables, { parameters, program: null }).toRecords();
}

it('answers constant counts without reading or copying source rows', () => {
  const input = Table.fromArrays(
    { v: Array.from({ length: 100_000 }, () => 0) },
    { types: { v: int32() } },
  );
  const run = prepare(
    'SELECT count(*) AS total, count(*) FILTER (WHERE 2 > 1) AS yes, count(*) FILTER (WHERE false) AS no, count(*) FILTER (WHERE NULL) AS unknown, count(7) AS present, sum(7) AS total_value FROM t',
    input,
  );
  const reads = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
  const copies = vi.spyOn(input, 'take');
  const cardinalityReads = vi.spyOn(input, 'numRows', 'get');
  expect(run()).toEqual([
    { total: 100000n, yes: 100000n, no: 0n, unknown: 0n, present: 100000n, total_value: 700000n },
  ]);
  expect(cardinalityReads.mock.calls.length).toBeLessThan(50);
  expect({ reads: reads.mock.calls.length, copies: copies.mock.calls.length }).toEqual({
    reads: 0,
    copies: 0,
  });
});

it('stops a completed global aggregate at the first non-null argument', () => {
  const input = Table.fromArrays({ v: [null, 2, 3, 4] }, { types: { v: int32() } });
  const run = prepare('SELECT any(v) AS first, count(*) AS n FROM t', input);
  const reads = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
  expect(run()).toEqual([{ first: 2, n: 4n }]);
  expect(reads.mock.calls.map(([row]) => row)).toEqual([0, 1]);
});

it('shares argument subexpressions across siblings without materializing argument arrays', () => {
  const input = Table.fromArrays({ v: [1, 2, 3] }, { types: { v: int32() } });
  const run = prepare(
    'SELECT any(v) AS first, sum(v + 1) AS total, max(v + 2) AS largest FROM t',
    input,
  );
  const column = input.getChildAt(0)!.toArrow();
  const reads = vi.spyOn(column, 'at');
  const arrays = vi.spyOn(column, 'toArray');
  expect(run()).toEqual([{ first: 1, total: 9n, largest: 5n }]);
  expect({ reads: reads.mock.calls.length, arrays: arrays.mock.calls.length }).toEqual({
    reads: 3,
    arrays: 0,
  });
});

it('discovers every group while skipping completed group arguments', () => {
  const input = Table.fromArrays(
    { k: [1, 1, 2, 2], v: [4, 5, 6, 7] },
    { types: { k: int32(), v: int32() } },
  );
  const run = prepare(
    'SELECT k, any(v) AS first, count(*) FILTER (WHERE false) AS n FROM t GROUP BY k',
    input,
  );
  const keys = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
  const arguments_ = vi.spyOn(input.getChildAt(1)!.toArrow(), 'at');
  expect(run()).toEqual([
    { k: 1, first: 4, n: 0n },
    { k: 2, first: 6, n: 0n },
  ]);
  expect({
    keys: keys.mock.calls.length,
    arguments: arguments_.mock.calls.map(([row]) => row),
  }).toEqual({ keys: 4, arguments: [0, 2] });
});

describe.each(['before_filter', 'after_filter'] as const)(
  '%s argument evaluation',
  (evaluation) => {
    const input = Table.fromArrays({ v: [1, 0] }, { types: { v: int32() } });
    it('applies the dialect contract to rejected argument errors', () => {
      const run = prepare(
        'SELECT sum(toInt64(1 / coalesce(v, 0))) FILTER (WHERE v != 0) AS n FROM t',
        input,
        evaluation,
      );
      if (evaluation === 'before_filter') {
        expect(run).toThrow(InMemoryConversionError);
      } else {
        expect(run()).toEqual([{ n: 1n }]);
      }
    });
    it('preserves accepted argument errors after an aggregate completes', () => {
      expect(
        prepare('SELECT any(toInt64(1 / coalesce(v, 0))) AS n FROM t', input, evaluation),
      ).toThrow(InMemoryConversionError);
    });
    it('does not evaluate throwing constants on empty input', () => {
      expect(
        prepare('SELECT any(toInt64(1 / 0)) AS n FROM t', input.slice(0, 0), evaluation)(),
      ).toEqual([{ n: 0n }]);
    });
  },
);

it('preserves predicate errors after an aggregate completes', () => {
  const input = Table.fromArrays({ v: [1, 0] }, { types: { v: int32() } });
  expect(
    prepare('SELECT any(v) FILTER (WHERE toInt64(1 / coalesce(v, 0)) > 0) AS n FROM t', input),
  ).toThrow(InMemoryConversionError);
});

it('shares projection subexpressions and skips constant WHERE scans', () => {
  const input = Table.fromArrays({ v: [1, 2, 3] }, { types: { v: int32() } });
  const run = prepare('SELECT v + v AS a FROM t WHERE 2 > 1', input);
  const reads = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
  expect(run()).toEqual([{ a: 2n }, { a: 4n }, { a: 6n }]);
  expect(reads.mock.calls.map(([row]) => row)).toEqual([0, 1, 2]);
});

it('evaluates a subexpression shared by several projected columns once per row', () => {
  const input = Table.fromArrays({ v: [1, 2, 3] }, { types: { v: int32() } });
  const run = prepare('SELECT v + v AS a, v + 1 AS b FROM t', input);
  const reads = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
  expect(run()).toEqual([
    { a: 2n, b: 2n },
    { a: 4n, b: 3n },
    { a: 6n, b: 4n },
  ]);
  expect(reads.mock.calls.map(([row]) => row)).toEqual([0, 1, 2]);
});

it('keeps overflow and sequential floating arithmetic when consuming repeated inputs', () => {
  const input = Table.fromArrays({ v: [0, 0] });
  expect(prepare('SELECT sum(toInt64(9223372036854775807)) AS n FROM t', input)()).toEqual([
    { n: -2n },
  ]);
  expect(
    prepare(
      'SELECT sum(0.1) AS n FROM t',
      Table.fromArrays({ v: Array.from({ length: 10 }, () => 0) }),
    )(),
  ).toEqual([{ n: 0.9999999999999999 }]);
});

it.each([
  ['any(toInt64(coalesce(v, 0)))', 2n],
  ['any(v > 0)', 1],
  ['any(CASE WHEN v > 0 THEN v ELSE 0 END)', 2],
] as const)('stops reading through safe casts in %s', (expression, expected) => {
  const input = Table.fromArrays({ v: [2, 3, 4] }, { types: { v: int32() } });
  const run = prepare(`SELECT ${expression} AS n FROM t`, input);
  const reads = vi.spyOn(input.getChildAt(0)!.toArrow(), 'at');
  expect(run()).toEqual([{ n: expected }]);
  expect(reads.mock.calls.map(([row]) => row)).toEqual([0]);
});

it('preserves inner conversion errors through safe outer casts', () => {
  const input = Table.fromArrays({ v: [1, 0] }, { types: { v: int32() } });
  expect(prepare('SELECT any(toFloat64(toInt64(1 / coalesce(v, 0)))) AS n FROM t', input)).toThrow(
    InMemoryConversionError,
  );
});

it('keeps explicit nullable-cast errors after an aggregate completes', () => {
  const input = Table.fromArrays({ v: [1, null] }, { types: { v: int32() } });
  expect(prepare('SELECT any(CAST(v AS Float64)) AS n FROM t', input)).toThrow(
    InMemoryNullConversionError,
  );
  expect(
    prepare('SELECT any(CAST(v AS Float64)) FILTER (WHERE v IS NOT NULL) AS n FROM t', input),
  ).toThrow(InMemoryNullConversionError);
  expect(
    prepare('SELECT CAST(v AS Float64) AS n FROM t', input, 'before_filter', {
      cast_keep_nullable: 1,
    })(),
  ).toEqual([{ n: 1 }, { n: null }]);
  expect(prepare('SELECT toFloat64(v) AS n FROM t', input)()).toEqual([{ n: 1 }, { n: null }]);
});
