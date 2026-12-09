import { describe, expect, test } from 'vitest';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import {
  InvalidGroupByValueError,
  InvalidLimitValueError,
  InvalidResolutionValueError,
  InvalidSelectValueError,
  InvalidTimeBoundValueError,
  InvalidWhereValueError,
  MaterializedCTEExpressionError,
} from './query_errors.ts';
import { walkQueryExpressions } from './resolve_query_expressions.ts';
import { StructuredRangeQueryNode } from './authored_structured_query_node.ts';

/** The table bindings as a `{ id → expression }` map for assertions. */
function tableMap(
  result: ReturnType<typeof walkQueryExpressions>,
): Map<string, AbstractExpression> {
  return new Map(result.tableBindings);
}

/** The collected value expressions, in walk order. */
function valueExprs(result: ReturnType<typeof walkQueryExpressions>): AbstractExpression[] {
  return result.valueExpressions.map((entry) => entry.expression);
}

describe('walkQueryExpressions: table (from/cte) bindings', () => {
  test('passes through a plain SQL string body unchanged', () => {
    const result = walkQueryExpressions({ '@expr/query': 'SELECT 1' });
    expect(result.reconstruct([])).toEqual({ '@expr/query': 'SELECT 1' });
    expect(result.tableBindings).toEqual([]);
    expect(result.valueExpressions).toEqual([]);
  });

  test('passes through a QueryObject body unchanged', () => {
    const result = walkQueryExpressions({
      '@expr/query': { sql: 'SELECT 1', parameters: { x: 1 } },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { sql: 'SELECT 1', parameters: { x: 1 } },
    });
    expect(result.tableBindings).toEqual([]);
  });

  test('passes through a string `from:` unchanged', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', select: 'ServiceName' },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: 'spans', select: 'ServiceName' },
    });
    expect(result.tableBindings).toEqual([]);
  });

  test('leaves a tagged query `from:` in place (recursed but not bound)', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: { query: { from: 'spans' } } },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: { query: { from: 'spans' } } },
    });
    expect(result.tableBindings).toEqual([]);
  });

  test('binds a query-expression `from:` as an external table (evaluated, not recursed)', () => {
    // A tagged query composes as a sub-query; an `@expr/*` query expression is
    // instead evaluated and injected as an external table, exactly like any
    // other non-tagged expression in `from:`.
    const queryExpr = { '@expr/query': { from: 'spans' } };
    const result = walkQueryExpressions({
      '@expr/query': { from: queryExpr, select: 'id' },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: '__inline_from', select: 'id' },
    });
    expect(tableMap(result).get('__inline_from')).toBe(queryExpr);
    expect(result.tableBindings).toHaveLength(1);
  });

  test('treats an @expr/context-wrapped query as a table binding, not a recursed subquery', () => {
    // `@expr/context` is not one of the recognized query tags, so the
    // whole wrapper is bound as an inline table (resolved late as
    // external data) rather than recursed and composed as a SQL
    // subquery — the inner `@expr/query` is left untouched inside it.
    const wrapped = {
      '@expr/context': {
        extend: { flag: { '@expr/literal': true } },
        expression: { '@expr/query': { from: 'spans' } },
      },
    };
    const result = walkQueryExpressions({ '@expr/query': { from: wrapped, select: 'id' } });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: '__inline_from', select: 'id' },
    });
    expect(tableMap(result).get('__inline_from')).toBe(wrapped);
    expect(result.valueExpressions).toEqual([]);
  });

  test('binds a non-query expression in the top-level `from:`', () => {
    const inlineExpr = { '@expr/get_context': 'userTable' };
    const result = walkQueryExpressions({
      '@expr/query': { from: inlineExpr, select: 'id' },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: '__inline_from', select: 'id' },
    });
    expect(tableMap(result).get('__inline_from')).toBe(inlineExpr);
    expect(result.tableBindings).toHaveLength(1);
  });

  test('binds a non-query expression nested inside a tagged query `from:`', () => {
    const inlineExpr = { '@expr/get_context': 'userTable' };
    const result = walkQueryExpressions({
      '@expr/query': { from: { range_query: { from: inlineExpr } } },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: { range_query: { from: '__inline_from_from' } } },
    });
    expect(tableMap(result).get('__inline_from_from')).toBe(inlineExpr);
  });

  test('passes through a join with a string target unchanged (key preserved)', () => {
    const result = walkQueryExpressions({
      '@expr/query': {
        from: 'spans',
        as: 's',
        left_join: { from: 'errors', as: 'e', on: 's.id = e.id' },
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        from: 'spans',
        as: 's',
        left_join: { from: 'errors', as: 'e', on: 's.id = e.id' },
      },
    });
    expect(result.tableBindings).toEqual([]);
  });

  test('binds a non-query expression in a join target', () => {
    const inlineExpr = { '@expr/get_context': 'userTable' };
    const result = walkQueryExpressions({
      '@expr/query': {
        from: 'spans',
        as: 's',
        inner_join: { from: inlineExpr, as: 'u', on: 's.id = u.id' },
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        from: 'spans',
        as: 's',
        inner_join: { from: '__inline_inner_join_from', as: 'u', on: 's.id = u.id' },
      },
    });
    expect(tableMap(result).get('__inline_inner_join_from')).toBe(inlineExpr);
    expect(result.tableBindings).toHaveLength(1);
  });

  test('binds a non-query expression nested inside a tagged `with.<name>.cte`', () => {
    const inlineExpr = { '@expr/get_context': 'userTable' };
    const result = walkQueryExpressions({
      '@expr/query': {
        with: { recent: { cte: { query: { from: inlineExpr } } } },
        from: 'recent',
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        with: { recent: { cte: { query: { from: '__inline_with_recent_cte_from' } } } },
        from: 'recent',
      },
    });
    expect(tableMap(result).get('__inline_with_recent_cte_from')).toBe(inlineExpr);
  });

  test('preserves CSE entries in `with:` unchanged', () => {
    const result = walkQueryExpressions({
      '@expr/query': { with: { total: { cse: 'sumIf(Value, x = 1)' } }, from: 'm' },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { with: { total: { cse: 'sumIf(Value, x = 1)' } }, from: 'm' },
    });
    expect(result.tableBindings).toEqual([]);
  });

  test('binds multiple non-query expressions in distinct positions with distinct ids', () => {
    const fromExpr = { '@expr/get_context': 'tableA' };
    const cteFromExpr = { '@expr/get_context': 'tableB' };
    const result = walkQueryExpressions({
      '@expr/query': {
        with: { foo: { cte: { query: { from: cteFromExpr } } } },
        from: fromExpr,
      },
    });
    expect(tableMap(result).get('__inline_from')).toBe(fromExpr);
    expect(tableMap(result).get('__inline_with_foo_cte_from')).toBe(cteFromExpr);
    expect(result.tableBindings).toHaveLength(2);
  });

  test('escapes non-identifier characters in `with.<name>` keys without lossy collapse', () => {
    const inlineExpr = { '@expr/get_context': 'tableA' };
    const result = walkQueryExpressions({
      '@expr/query': {
        with: { 'a.b-c_d': { cte: { query: { from: inlineExpr } } } },
        from: 'a.b-c_d',
      },
    });
    // `.` -> `_x2e`, `-` -> `_x2d`, literal `_` -> `__`.
    expect(tableMap(result).get('__inline_with_a_x2eb_x2dc__d_cte_from')).toBe(inlineExpr);
  });

  test('distinct `with.<name>` keys never collide after escaping', () => {
    const exprA = { '@expr/get_context': 'tableA' };
    const exprB = { '@expr/get_context': 'tableB' };
    const result = walkQueryExpressions({
      '@expr/query': {
        with: {
          'a-b': { cte: { query: { from: exprA } } },
          a_b: { cte: { query: { from: exprB } } },
        },
        from: 'a-b',
      },
    });
    expect(result.tableBindings).toHaveLength(2);
    const values = [...tableMap(result).values()];
    expect(values).toContain(exprA);
    expect(values).toContain(exprB);
  });

  test('binds a non-query CTE body under a path-based id that the CTE reads', () => {
    const inlineExpr = { '@expr/get_context': 'tableA' };
    const result = walkQueryExpressions({
      '@expr/query': { with: { foo: { cte: inlineExpr } }, from: 'foo' },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        with: { foo: { cte: { unbound_query: { from: '__inline_with_foo_cte' } } } },
        from: 'foo',
      },
    });
    expect(tableMap(result).get('__inline_with_foo_cte')).toBe(inlineExpr);
    expect(Object.fromEntries(result.cteBindings)).toEqual({ __inline_with_foo_cte: 'foo' });
  });

  test('keeps `materialized` on a tagged-query CTE it rebuilds', () => {
    const inlineExpr = { '@expr/get_context': 'userTable' };
    const result = walkQueryExpressions({
      '@expr/query': {
        with: { recent: { cte: { query: { from: inlineExpr } }, materialized: true } },
        from: 'recent',
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        with: {
          recent: {
            cte: { query: { from: '__inline_with_recent_cte_from' } },
            materialized: true,
          },
        },
        from: 'recent',
      },
    });
  });

  test('refuses `materialized` on a CTE body that is an evaluated expression', () => {
    expect(() =>
      walkQueryExpressions({
        '@expr/query': {
          with: { foo: { cte: { '@expr/get_context': 'tableA' }, materialized: true } },
          from: 'foo',
        },
      }),
    ).toThrow(new MaterializedCTEExpressionError('foo'));
  });

  test('binds CTE expressions with one name in two union arms under separate ids', () => {
    const exprA = { '@expr/get_context': 'tableA' };
    const exprB = { '@expr/get_context': 'tableB' };
    const arm = (cte: { '@expr/get_context': string }) => ({
      query: { with: { events: { cte } }, from: 'events' },
    });
    const result = walkQueryExpressions({
      '@expr/query': { union_all: [arm(exprA), arm(exprB)] },
    });
    expect(Object.fromEntries(tableMap(result))).toEqual({
      __inline_union_all_0_with_events_cte: exprA,
      __inline_union_all_1_with_events_cte: exprB,
    });
  });

  test('keeps a bound CTE beside CSE / tagged-query-CTE entries', () => {
    const inlineExpr = { '@expr/get_context': 'tableA' };
    const result = walkQueryExpressions({
      '@expr/query': {
        with: {
          inline_t: { cte: inlineExpr },
          total: { cse: 'sumIf(Value, x = 1)' },
          recent: { cte: { query: { from: 'spans' } } },
        },
        from: 'recent',
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        with: {
          inline_t: { cte: { unbound_query: { from: '__inline_with_inline__t_cte' } } },
          total: { cse: 'sumIf(Value, x = 1)' },
          recent: { cte: { query: { from: 'spans' } } },
        },
        from: 'recent',
      },
    });
    expect(tableMap(result).get('__inline_with_inline__t_cte')).toBe(inlineExpr);
    expect(result.tableBindings).toHaveLength(1);
  });

  test('preserves siblings and surrounding query options', () => {
    const inlineExpr = { '@expr/get_context': 'userTable' };
    const result = walkQueryExpressions({
      '@expr/range_query': {
        from: inlineExpr,
        select: { as: { id: 'id' } },
        where: 'id > 0',
        resolution: 'high',
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/range_query': {
        from: '__inline_from',
        select: { as: { id: 'id' } },
        where: 'id > 0',
        resolution: 'high',
      },
    });
  });
});

describe('walkQueryExpressions: union arms', () => {
  test('binds an expression arm under its index and recurses a tagged arm', () => {
    const rows = { '@expr/get': 'rows' };
    const inner = { '@expr/get': 'inner' };
    const result = walkQueryExpressions({
      '@expr/query': {
        union_all: ['spans', rows, { query: { from: inner, select: 'id' } }],
        limit: 5,
      },
    });
    expect(result.reconstruct([])).toEqual({
      '@expr/query': {
        union_all: [
          'spans',
          '__inline_union_all_1',
          { query: { from: '__inline_union_all_2_from', select: 'id' } },
        ],
        limit: 5,
      },
    });
    expect(tableMap(result).get('__inline_union_all_1')).toBe(rows);
    expect(tableMap(result).get('__inline_union_all_2_from')).toBe(inner);
  });

  test('collects a value expression in a union level and in an arm', () => {
    const limit = { '@expr/get_context': 'limit' };
    const where = { '@expr/get_context': 'predicate' };
    const result = walkQueryExpressions({
      '@expr/query': {
        union_all: [{ query: { from: 'a', where } }, { query: { from: 'b' } }],
        limit,
      },
    });
    expect(valueExprs(result)).toEqual([where, limit]);
    expect(result.reconstruct(['x > 1', 3])).toEqual({
      '@expr/query': {
        union_all: [{ query: { from: 'a', where: 'x > 1' } }, { query: { from: 'b' } }],
        limit: 3,
      },
    });
  });
});

describe('walkQueryExpressions: from relations', () => {
  const arm = { '@expr/get_context': 'arm' };
  const joined = { '@expr/get_context': 'joined' };
  const cte = { '@expr/get_context': 'cte' };
  const limit = { '@expr/get': 'limit' };
  const expr: AnyQueryExpression = {
    '@expr/query': {
      with: { c: { cte } },
      from: { query: { union_all: [arm, 'b'] } },
      inner_join: { from: joined, using: ['id'] },
      limit,
    },
  };

  test('lists the from slot bindings without the CTE leaf', () => {
    expect([...walkQueryExpressions(expr).fromBindingIds]).toEqual([
      '__inline_from_union_all_0',
      '__inline_inner_join_from',
    ]);
  });

  test('substitutes relations and keeps every other position as authored', () => {
    const result = walkQueryExpressions(expr);
    const events = { table_function: { name: 'merge', arguments: ["'events'"] } };
    const relations = new Map([['__inline_from_union_all_0', events]]);
    expect(result.withFromRelations(relations)).toEqual({
      '@expr/query': {
        with: { c: { cte } },
        from: { query: { union_all: [events, 'b'] } },
        inner_join: { from: joined, using: ['id'] },
        limit,
      },
    });
  });
});

describe('walkQueryExpressions: value (limit) expressions', () => {
  test('collects a top-level `limit` expression and reconstructs the resolved value', () => {
    const limitExpr = { '@expr/get_context': 'pageSize' };
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', limit: limitExpr },
    });
    expect(valueExprs(result)).toEqual([limitExpr]);
    expect(result.tableBindings).toEqual([]);
    expect(result.reconstruct([25])).toEqual({ '@expr/query': { from: 'spans', limit: 25 } });
  });

  test('leaves a literal `limit` untouched (number, tuple, object)', () => {
    const limits: Array<number | [number, number] | { limit: number; offset: number }> = [
      10,
      [10, 5],
      { limit: 10, offset: 5 },
    ];
    for (const limit of limits) {
      const result = walkQueryExpressions({ '@expr/query': { from: 'spans', limit } });
      expect(result.valueExpressions).toEqual([]);
      expect(result.reconstruct([])).toEqual({ '@expr/query': { from: 'spans', limit } });
    }
  });

  test('accepts tuple and object resolved limit values', () => {
    const limitExpr = { '@expr/get_context': 'page' };
    const tuple = walkQueryExpressions({ '@expr/query': { from: 'spans', limit: limitExpr } });
    expect(tuple.reconstruct([[10, 5]])).toEqual({
      '@expr/query': { from: 'spans', limit: [10, 5] },
    });
    const object = walkQueryExpressions({ '@expr/query': { from: 'spans', limit: limitExpr } });
    expect(object.reconstruct([{ limit: 10, offset: 5 }])).toEqual({
      '@expr/query': { from: 'spans', limit: { limit: 10, offset: 5 } },
    });
  });

  test('collects a `limit` expression nested inside a tagged query `from:`', () => {
    const limitExpr = { '@expr/get_context': 'pageSize' };
    const result = walkQueryExpressions({
      '@expr/query': { from: { range_query: { from: 'spans', limit: limitExpr } } },
    });
    expect(valueExprs(result)).toEqual([limitExpr]);
    expect(result.reconstruct([7])).toEqual({
      '@expr/query': { from: { range_query: { from: 'spans', limit: 7 } } },
    });
  });

  test('a `limit` expression coexists with an inline `from:` expression', () => {
    const fromExpr = { '@expr/get_context': 'userTable' };
    const limitExpr = { '@expr/get_context': 'pageSize' };
    const result = walkQueryExpressions({
      '@expr/query': { from: fromExpr, limit: limitExpr },
    });
    expect(tableMap(result).get('__inline_from')).toBe(fromExpr);
    expect(valueExprs(result)).toEqual([limitExpr]);
    expect(result.reconstruct([50])).toEqual({
      '@expr/query': { from: '__inline_from', limit: 50 },
    });
  });

  test('throws InvalidLimitValueError when the resolved value is not a valid limit', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', limit: { '@expr/get_context': 'pageSize' } },
    });
    expect(() => result.reconstruct(['not-a-number'])).toThrow(InvalidLimitValueError);
  });
});

describe('walkQueryExpressions: select / group_by expressions', () => {
  test('collects a whole-clause `select` expression and inlines its resolved value', () => {
    const selectExpr = { '@expr/get_context': 'metric' };
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', select: selectExpr },
    });
    expect(valueExprs(result)).toEqual([selectExpr]);
    expect(result.reconstruct(['Cost'])).toEqual({
      '@expr/query': { from: 'spans', select: 'Cost' },
    });
  });

  test('collects an expression `select` *item* and rebuilds the array around it', () => {
    const metricExpr = { '@expr/get_context': 'metric' };
    const result = walkQueryExpressions({
      '@expr/query': {
        from: 'spans',
        select: [{ as: { dow: 'toDayOfWeek(TimeUnix)' } }, metricExpr],
      },
    });
    expect(valueExprs(result)).toEqual([metricExpr]);
    expect(result.reconstruct(['Cost'])).toEqual({
      '@expr/query': { from: 'spans', select: [{ as: { dow: 'toDayOfWeek(TimeUnix)' } }, 'Cost'] },
    });
  });

  test('collects an expression *value* inside a select alias-map (the named-column pattern)', () => {
    // `{ Metric: <expression> }` — one named column driven from state — is the
    // portable-metric form a `@block/case` collapses to.
    const metricExpr = { '@expr/get_context': 'rhythm_metric' };
    const result = walkQueryExpressions({
      '@expr/query': {
        from: 'otel_metrics_sum',
        select: [{ as: { dow: 'toDayOfWeek(TimeUnix)' } }, { as: { Metric: metricExpr } }],
        group_by: 'dow',
      },
    });
    expect(valueExprs(result)).toEqual([metricExpr]);
    expect(result.reconstruct(['Cost'])).toEqual({
      '@expr/query': {
        from: 'otel_metrics_sum',
        select: [{ as: { dow: 'toDayOfWeek(TimeUnix)' } }, { as: { Metric: 'Cost' } }],
        group_by: 'dow',
      },
    });
  });

  test('leaves a literal `select` untouched', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', select: { as: { p95: 'quantile(0.95)(Duration)' } } },
    });
    expect(result.valueExpressions).toEqual([]);
    expect(result.reconstruct([])).toEqual({
      '@expr/query': { from: 'spans', select: { as: { p95: 'quantile(0.95)(Duration)' } } },
    });
  });

  test('a resolved `select` string is legitimate (unlike limit/order_by)', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', select: { '@expr/get_context': 'metric' } },
    });
    expect(result.reconstruct(['avg(Duration)'])).toEqual({
      '@expr/query': { from: 'spans', select: 'avg(Duration)' },
    });
  });

  test('throws InvalidSelectValueError when a `select` resolves to a bare scalar', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', select: { '@expr/get_context': 'metric' } },
    });
    expect(() => result.reconstruct([42])).toThrow(InvalidSelectValueError);
  });

  test('collects a `group_by` expression and inlines its resolved dimension', () => {
    const dimExpr = { '@expr/get_context': 'dimension' };
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', group_by: dimExpr },
    });
    expect(valueExprs(result)).toEqual([dimExpr]);
    expect(result.reconstruct(['ServiceName'])).toEqual({
      '@expr/query': { from: 'spans', group_by: 'ServiceName' },
    });
  });

  test('throws InvalidGroupByValueError when a `group_by` resolves to a bare scalar', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', group_by: { '@expr/get_context': 'dimension' } },
    });
    expect(() => result.reconstruct([42])).toThrow(InvalidGroupByValueError);
  });

  test('a `group_by` resolving to an empty {} drops the grouping (no grouping)', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', group_by: { '@expr/get_context': 'dimension' } },
    });
    const rebuilt = result.reconstruct([{}]) as { '@expr/query': { group_by?: unknown } };
    expect(rebuilt['@expr/query'].group_by).toBeUndefined();
  });

  test('a `select` resolving to an empty {} is an error (select nothing has no meaning)', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', select: { '@expr/get_context': 'metric' } },
    });
    expect(() => result.reconstruct([{}])).toThrow(InvalidSelectValueError);
  });

  test('collects an expression `group_by` *item* and rebuilds the list around it', () => {
    const dimExpr = { '@expr/get_context': 'breakdown' };
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', group_by: ['ServiceName', dimExpr] },
    });
    expect(valueExprs(result)).toEqual([dimExpr]);
    expect(result.reconstruct(['SpanKind'])).toEqual({
      '@expr/query': { from: 'spans', group_by: ['ServiceName', 'SpanKind'] },
    });
  });
});

describe('walkQueryExpressions: where expressions', () => {
  test('collects a `where` expression and inlines the resolved predicate', () => {
    const whereExpr = { '@expr/get_context': 'predicate' };
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', where: whereExpr },
    });
    expect(valueExprs(result)).toEqual([whereExpr]);
    expect(result.reconstruct(["SeverityText = 'ERROR'"])).toEqual({
      '@expr/query': { from: 'spans', where: "SeverityText = 'ERROR'" },
    });
  });

  test('leaves a literal `where` untouched (string and fragment)', () => {
    const text = walkQueryExpressions({ '@expr/query': { from: 'spans', where: 'a = 1' } });
    expect(valueExprs(text)).toEqual([]);
    expect(text.reconstruct([])).toEqual({ '@expr/query': { from: 'spans', where: 'a = 1' } });

    const fragment = { sql: 'a = {x:UInt8}', parameters: { x: 1 } };
    const object = walkQueryExpressions({ '@expr/query': { from: 'spans', where: fragment } });
    expect(valueExprs(object)).toEqual([]);
    expect(object.reconstruct([])).toEqual({ '@expr/query': { from: 'spans', where: fragment } });
  });

  test('a resolved `{ sql, parameters }` fragment is accepted', () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', where: { '@expr/get_context': 'predicate' } },
    });
    const fragment = { sql: 'ServiceName = {svc:String}', parameters: { svc: 'cart' } };
    const rebuilt = result.reconstruct([fragment]) as { '@expr/query': { where?: unknown } };
    expect(rebuilt['@expr/query'].where).toEqual(fragment);
  });

  test("a `where` resolving to '' drops the clause (a control spelling 'no filter')", () => {
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', where: { '@expr/get_context': 'predicate' } },
    });
    const rebuilt = result.reconstruct(['']) as { '@expr/query': { where?: unknown } };
    expect(rebuilt['@expr/query'].where).toBeUndefined();
  });

  test('throws InvalidWhereValueError when a `where` resolves to a non-text value', () => {
    // A dropped predicate widens the result set, so a malformed one fails loudly
    // rather than quietly showing rows the author meant to exclude.
    const result = walkQueryExpressions({
      '@expr/query': { from: 'spans', where: { '@expr/get_context': 'predicate' } },
    });
    expect(() => result.reconstruct([false])).toThrow(InvalidWhereValueError);
    expect(() => result.reconstruct([42])).toThrow(InvalidWhereValueError);
    expect(() => result.reconstruct([null])).toThrow(InvalidWhereValueError);
  });
});

describe('walkQueryExpressions: resolution / timerange expressions', () => {
  test('collects a `resolution` expression and inlines the resolved value', () => {
    const resExpr = { '@expr/get_context': 'grain' };
    const result = walkQueryExpressions({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: resExpr },
    });
    expect(valueExprs(result)).toEqual([resExpr]);
    expect(result.reconstruct(['none'])).toEqual({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: 'none' },
    });
  });

  test('throws InvalidResolutionValueError when a `resolution` resolves to a bad value', () => {
    const result = walkQueryExpressions({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: { '@expr/get_context': 'grain' } },
    });
    expect(() => result.reconstruct(['medium'])).toThrow(InvalidResolutionValueError);
  });

  test('inlines a resolved bucket-width clamp', () => {
    const clamped = { high: { min_interval: { value: 1, unit: 'minutes' } } };
    const result = walkQueryExpressions({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: { '@expr/get_context': 'grain' } },
    });
    expect(result.reconstruct([clamped])).toEqual({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: clamped },
    });
  });

  test('inlines a resolved fixed bucket width', () => {
    const fixed = { interval: { value: 5, unit: 'minutes' } };
    const result = walkQueryExpressions({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: { '@expr/get_context': 'grain' } },
    });
    expect(result.reconstruct([fixed])).toEqual({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: fixed },
    });
  });

  test.each([
    ['a fixed width that is not an interval', { interval: '5m' }],
    ['a fixed width beside a level', { interval: { value: 5, unit: 'minutes' }, high: {} }],
    ['an unknown level', { medium: { min_interval: { value: 1, unit: 'minutes' } } }],
    ['two levels at once', { low: {}, high: {} }],
    ['an unknown bound', { high: { min_bucket: { value: 1, unit: 'minutes' } } }],
    ['a bound that is not an interval', { high: { min_interval: '1m' } }],
    // Rejected by `positiveTimeIntervalSchema` when authored literally, so the
    // expression path has to reject them too — an unknown unit otherwise makes
    // `intervalToMs` NaN and the bound silently stops applying.
    ['an unknown unit', { high: { min_interval: { value: 1, unit: 'fortnights' } } }],
    ['a zero width', { high: { min_interval: { value: 0, unit: 'minutes' } } }],
    ['a negative width', { high: { max_interval: { value: -5, unit: 'minutes' } } }],
    ['a fractional width', { high: { max_interval: { value: 0.5, unit: 'seconds' } } }],
    ['a stray sibling key', { high: { min_interval: { value: 1, unit: 'minutes' } }, typo: 1 }],
  ])('throws InvalidResolutionValueError for a clamp with %s', (_label, value) => {
    const result = walkQueryExpressions({
      '@expr/unbound_query': { sql: 'SELECT 1', resolution: { '@expr/get_context': 'grain' } },
    });
    expect(() => result.reconstruct([value])).toThrow(InvalidResolutionValueError);
  });

  test('collects a `timerange.transform` expression and inlines it', () => {
    const transformExpr = { '@expr/get_context': 'compare_to' };
    const result = walkQueryExpressions({
      '@expr/unbound_query': { sql: 'SELECT 1', timerange: { transform: transformExpr } },
    });
    expect(valueExprs(result)).toEqual([transformExpr]);
    expect(result.reconstruct([{ shift: 'previous_week' }])).toEqual({
      '@expr/unbound_query': {
        sql: 'SELECT 1',
        timerange: { transform: { shift: 'previous_week' } },
      },
    });
  });

  test('collects `timerange.start` / `.end` expressions and inlines their bounds', () => {
    const startExpr = { '@expr/get_context': 'from' };
    const endExpr = { '@expr/get_context': 'to' };
    const result = walkQueryExpressions({
      '@expr/unbound_query': {
        sql: 'SELECT 1',
        timerange: { start: startExpr, end: endExpr },
      },
    });
    expect(valueExprs(result)).toEqual([startExpr, endExpr]);
    expect(result.reconstruct(['now-7d', 'now'])).toEqual({
      '@expr/unbound_query': { sql: 'SELECT 1', timerange: { start: 'now-7d', end: 'now' } },
    });
  });

  test('leaves a literal `timerange` untouched (transform preserved)', () => {
    const result = walkQueryExpressions({
      '@expr/unbound_query': {
        sql: 'SELECT 1',
        timerange: { start: 'now-1h', transform: { shift: 'previous_period' } },
      },
    });
    expect(result.valueExpressions).toEqual([]);
    expect(result.reconstruct([])).toEqual({
      '@expr/unbound_query': {
        sql: 'SELECT 1',
        timerange: { start: 'now-1h', transform: { shift: 'previous_period' } },
      },
    });
  });

  test('throws InvalidTimeBoundValueError when a bound resolves to a non-bound', () => {
    const result = walkQueryExpressions({
      '@expr/unbound_query': {
        sql: 'SELECT 1',
        timerange: { start: { '@expr/get_context': 'from' } },
      },
    });
    expect(() => result.reconstruct([true])).toThrow(InvalidTimeBoundValueError);
  });
});

describe('authored query walk', () => {
  test('walks once per authored query and reconstructs a tree without value expressions once', () => {
    const query = new StructuredRangeQueryNode(
      '@expr/query',
      { from: { '@expr/literal': [] }, select: 'a' },
      null,
    );
    const walked = query.walk;
    expect(query.walk).toBe(walked);
    expect(walked.reconstruct([])).toBe(walked.reconstruct([]));
    expect({ reconstructed: walked.reconstruct([]), skeleton: walked.skeleton }).toEqual({
      reconstructed: { '@expr/query': { from: '__inline_from', select: 'a' } },
      skeleton: { '@expr/query': { from: '__inline_from', select: 'a' } },
    });
  });

  test('a skeleton leaves out the context options and clauses that hold an expression', () => {
    const options = walkQueryExpressions({
      '@expr/query': { from: 't', select: 'a', resolution: { '@expr/state': 'r' } },
    } as AnyQueryExpression);
    const body = walkQueryExpressions({
      '@expr/query': {
        from: { query: { from: 't', select: 'a', order_by: { '@expr/state': 'o' } } },
        select: 'a',
      },
    } as AnyQueryExpression);
    expect({ options: options.skeleton, body: body.skeleton }).toEqual({
      options: { '@expr/query': { from: 't', select: 'a' } },
      body: { '@expr/query': { from: { query: { from: 't', select: 'a' } }, select: 'a' } },
    });
  });
});
