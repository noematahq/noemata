import { describe, expect, test } from 'vitest';
import { StructuralDialect } from './compile/test_dialect.ts';
import type { LoweringContext } from './lowering_context.ts';
import { QueryMeasure } from './query_measure.ts';
import {
  isQueryExpressionNode,
  q,
  queryNodeClass,
  QueryIdentifierNode,
  QueryQualifiedIdentifierNode,
  QueryUnqualifiedIdentifierNode,
  type QueryExpressionNode,
} from './query_node.ts';
import { QuerySyntax } from './query_syntax.ts';

describe('q constructors', () => {
  test('param', () => {
    expect(q.uncached.param('min', 500, 'uint32')).toEqual({
      kind: 'param',
      body: { name: 'min', value: 500, type: 'uint32' },
    });
  });

  test('ident, scalar and qualified path', () => {
    expect(q.uncached.ident('ServiceName')).toEqual({ kind: 'identifier', body: 'ServiceName' });
    expect(q.uncached.ident(['db', 'tbl'])).toEqual({ kind: 'identifier', body: ['db', 'tbl'] });
  });

  test('ident builds an unqualified identifier for a name and a qualified one for a longer path', () => {
    const classOf = (node: QueryIdentifierNode) =>
      QueryUnqualifiedIdentifierNode.is(node)
        ? 'unqualified'
        : QueryQualifiedIdentifierNode.is(node)
          ? 'qualified'
          : 'other';
    expect({
      name: classOf(q.uncached.ident('a')),
      onePart: [classOf(q.uncached.ident(['a'])), q.uncached.ident(['a']).body],
      path: classOf(q.uncached.ident(['db', 'a'])),
      cachedName: classOf(q.cached.ident('a')),
      cachedPath: classOf(q.cached.ident(['db', 'a'])),
      unqualified: classOf(q.uncached.unqualifiedIdentifier('a')),
      qualified: classOf(q.uncached.qualifiedIdentifier(['db', 'a'])),
      cachedOnce: q.cached.unqualifiedIdentifier('a') === q.cached.ident('a'),
      base:
        QueryIdentifierNode.is(q.uncached.ident('a')) &&
        QueryIdentifierNode.is(q.uncached.ident(['db', 'a'])),
    }).toEqual({
      name: 'unqualified',
      onePart: ['unqualified', 'a'],
      path: 'qualified',
      cachedName: 'unqualified',
      cachedPath: 'qualified',
      unqualified: 'unqualified',
      qualified: 'qualified',
      cachedOnce: true,
      base: true,
    });
    expect(() => q.uncached.qualifiedIdentifier(['a'])).toThrow(TypeError);
  });

  test('literals keep a number as written and a string as its value', () => {
    expect(q.uncached.number(1)).toEqual({ kind: 'literal', body: { number: { text: '1' } } });
    expect(q.uncached.number('1.10')).toEqual({
      kind: 'literal',
      body: { number: { text: '1.10' } },
    });
    expect(q.uncached.string("it's")).toEqual({
      kind: 'literal',
      body: { string: { value: "it's" } },
    });
    expect(q.uncached.bool(true)).toEqual({ kind: 'literal', body: { bool: { value: true } } });
    expect(q.uncached.null()).toEqual({ kind: 'literal', body: { null: {} } });
    expect(q.uncached.literal({ number: { text: '2' } })).toEqual(q.uncached.number(2));
  });

  test('syntax omits parameters when absent', () => {
    expect(q.uncached.syntax.statement('SELECT 1')).toEqual({
      kind: 'syntax',
      body: { syntax: new QuerySyntax('statement', 'SELECT 1', null) },
    });
    expect(q.uncached.syntax.expression({ sql: 'x = {p:String}', parameters: { p: 'a' } })).toEqual(
      {
        kind: 'syntax',
        body: {
          syntax: new QuerySyntax('expression', 'x = {p:String}', null),
          parameters: { p: 'a' },
        },
      },
    );
  });

  test('cte wraps a name and body', () => {
    const name = (text: string) => ({ kind: 'identifier', body: text });
    const raw = {
      kind: 'syntax',
      body: { syntax: new QuerySyntax('statement', 'SELECT 1', null) },
    };
    expect(
      q.uncached.cte(
        q.uncached.unqualifiedIdentifier('logs'),
        q.uncached.syntax.statement('SELECT 1'),
      ),
    ).toEqual({
      kind: 'cte',
      body: { name: name('logs'), body: raw },
    });
    expect(
      q.uncached.cte(
        q.uncached.unqualifiedIdentifier('walk'),
        q.uncached.syntax.statement('SELECT 1'),
        {
          columns: ['depth'],
        },
      ),
    ).toEqual({
      kind: 'cte',
      body: { name: name('walk'), columns: ['depth'], body: raw },
    });
    expect(
      q.uncached.cte(
        q.uncached.unqualifiedIdentifier('once'),
        q.uncached.syntax.statement('SELECT 1'),
        {
          materialized: true,
        },
      ),
    ).toEqual({
      kind: 'cte',
      body: { name: name('once'), materialized: true, body: raw },
    });
  });

  test('structural SELECT helpers', () => {
    expect(q.uncached.call(['analytics', 'normalize'], [q.uncached.ident('Duration')])).toEqual({
      kind: 'function_call',
      body: {
        name: ['analytics', 'normalize'],
        arguments: [q.uncached.ident('Duration')],
      },
    });
    expect(
      q.uncached.aggregate(
        'percentile_cont',
        { expressions: [q.uncached.param('percentile', 0.95, 'float64')] },
        {
          within_group: [q.uncached.sort(q.uncached.ident('Duration'), { direction: { asc: {} } })],
          filter: q.uncached.isNull(q.uncached.ident('Duration'), { negated: true }),
        },
      ),
    ).toEqual({
      kind: 'aggregate_call',
      body: {
        name: 'percentile_cont',
        arguments: { expressions: [q.uncached.param('percentile', 0.95, 'float64')] },
        within_group: [q.uncached.sort(q.uncached.ident('Duration'), { direction: { asc: {} } })],
        filter: q.uncached.isNull(q.uncached.ident('Duration'), { negated: true }),
      },
    });
    expect(
      q.uncached.binary(
        q.uncached.ident('Duration'),
        { greater_than_or_equal: {} },
        q.uncached.param('min', 500, 'uint64'),
      ),
    ).toEqual({
      kind: 'binary',
      body: {
        left: q.uncached.ident('Duration'),
        operator: { greater_than_or_equal: {} },
        right: q.uncached.param('min', 500, 'uint64'),
      },
    });
    expect(q.uncached.unary({ minus: {} }, q.uncached.ident('Duration'))).toEqual({
      kind: 'unary',
      body: { operator: { minus: {} }, expression: q.uncached.ident('Duration') },
    });
    expect(
      q.uncached.case({
        branches: [
          {
            when: q.uncached.isNull(q.uncached.ident('Duration')),
            then: q.uncached.param('zero', 0, 'uint64'),
          },
        ],
        else: q.uncached.ident('Duration'),
      }),
    ).toEqual({
      kind: 'case',
      body: {
        branches: [
          {
            when: q.uncached.isNull(q.uncached.ident('Duration')),
            then: q.uncached.param('zero', 0, 'uint64'),
          },
        ],
        else: q.uncached.ident('Duration'),
      },
    });
    expect(q.uncached.cast(q.uncached.ident('Duration'), 'float64')).toEqual({
      kind: 'cast',
      body: { expression: q.uncached.ident('Duration'), type: 'float64' },
    });
    expect(q.uncached.interval(2, 'minute')).toEqual({
      kind: 'interval_literal',
      body: { value: 2, unit: 'minute' },
    });
    expect(
      q.uncached.subscript(
        q.uncached.ident('ResourceAttributes'),
        q.uncached.param('key', 'service.name', 'string'),
      ),
    ).toEqual({
      kind: 'subscript',
      body: {
        expression: q.uncached.ident('ResourceAttributes'),
        index: q.uncached.param('key', 'service.name', 'string'),
      },
    });
    expect(
      q.uncached.row([q.uncached.ident('ServiceName'), q.uncached.ident('StatusCode')]),
    ).toEqual({
      kind: 'row',
      body: { expressions: [q.uncached.ident('ServiceName'), q.uncached.ident('StatusCode')] },
    });
    expect(
      q.uncached.scalarSubquery(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Duration'))],
          from: q.uncached.ident('spans'),
        }),
      ),
    ).toEqual({
      kind: 'scalar_subquery',
      body: {
        query: q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Duration'))],
          from: q.uncached.ident('spans'),
        }),
      },
    });
    expect(
      q.uncached.like(
        q.uncached.ident('ServiceName'),
        q.uncached.param('pattern', 'api%', 'string'),
        {
          negated: true,
          escape: q.uncached.param('escape', '\\', 'string'),
        },
      ),
    ).toEqual({
      kind: 'like',
      body: {
        expression: q.uncached.ident('ServiceName'),
        pattern: q.uncached.param('pattern', 'api%', 'string'),
        negated: true,
        escape: q.uncached.param('escape', '\\', 'string'),
      },
    });
    expect(
      q.uncached.in(q.uncached.ident('StatusCode'), {
        values: { expressions: [q.uncached.param('ok', 200, 'uint32')] },
      }),
    ).toEqual({
      kind: 'in',
      body: {
        expression: q.uncached.ident('StatusCode'),
        source: { values: { expressions: [q.uncached.param('ok', 200, 'uint32')] } },
      },
    });
    expect(
      q.uncached.between(
        q.uncached.ident('Duration'),
        q.uncached.param('low', 10, 'uint64'),
        q.uncached.param('high', 20, 'uint64'),
        {
          symmetry: { symmetric: {} },
        },
      ),
    ).toEqual({
      kind: 'between',
      body: {
        expression: q.uncached.ident('Duration'),
        lower: q.uncached.param('low', 10, 'uint64'),
        upper: q.uncached.param('high', 20, 'uint64'),
        symmetry: { symmetric: {} },
      },
    });
    expect(q.uncached.isNull(q.uncached.ident('TraceId'), { negated: true })).toEqual({
      kind: 'is_null',
      body: { expression: q.uncached.ident('TraceId'), negated: true },
    });
    expect(
      q.uncached.aliasedRelation(q.uncached.ident('spans'), q.uncached.unqualifiedIdentifier('s')),
    ).toEqual({
      kind: 'aliased_relation',
      body: { relation: q.uncached.ident('spans'), alias: q.uncached.ident('s') },
    });
    expect(
      q.uncached.aliasedRelation(
        q.uncached.values([[q.uncached.param('value', 1, 'int64')]]),
        q.uncached.unqualifiedIdentifier('v'),
        ['value'],
      ),
    ).toEqual({
      kind: 'aliased_relation',
      body: {
        relation: {
          kind: 'values',
          body: { rows: [{ expressions: [q.uncached.param('value', 1, 'int64')] }] },
        },
        alias: q.uncached.ident('v'),
        columns: ['value'],
      },
    });
    expect(
      q.uncached.join({
        left: {
          left: q.uncached.aliasedRelation(
            q.uncached.ident('spans'),
            q.uncached.unqualifiedIdentifier('s'),
          ),
          right: q.uncached.aliasedRelation(
            q.uncached.ident('logs'),
            q.uncached.unqualifiedIdentifier('l'),
          ),
          condition: {
            on: q.uncached.binary(
              q.uncached.ident(['s', 'TraceId']),
              { equal: {} },
              q.uncached.ident(['l', 'TraceId']),
            ),
          },
        },
      }),
    ).toEqual({
      kind: 'join',
      body: {
        left: {
          left: q.uncached.aliasedRelation(
            q.uncached.ident('spans'),
            q.uncached.unqualifiedIdentifier('s'),
          ),
          right: q.uncached.aliasedRelation(
            q.uncached.ident('logs'),
            q.uncached.unqualifiedIdentifier('l'),
          ),
          condition: {
            on: q.uncached.binary(
              q.uncached.ident(['s', 'TraceId']),
              { equal: {} },
              q.uncached.ident(['l', 'TraceId']),
            ),
          },
        },
      },
    });
    expect(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.ident('Duration')),
        q.uncached.unqualifiedIdentifier('Latency'),
      ),
    ).toEqual({
      kind: 'aliased_select_item',
      body: {
        item: {
          kind: 'select_item',
          body: { expression: { kind: 'identifier', body: 'Duration' } },
        },
        alias: { kind: 'identifier', body: 'Latency' },
      },
    });
    expect(q.uncached.selectStar(q.uncached.ident('spans'))).toEqual({
      kind: 'select_star',
      body: { qualifier: { kind: 'identifier', body: 'spans' } },
    });
    expect(
      q.uncached.sort(q.uncached.ident('Duration'), {
        direction: { desc: {} },
        nulls: { last: {} },
      }),
    ).toEqual({
      kind: 'sort',
      body: {
        expression: { kind: 'identifier', body: 'Duration' },
        direction: { desc: {} },
        nulls: { last: {} },
      },
    });
    expect(
      q.uncached.window({
        expression: q.uncached.syntax.expression('sum(Duration)'),
        partition_by: [q.uncached.ident('ServiceName')],
        order_by: [q.uncached.sort(q.uncached.ident('Timestamp'))],
      }),
    ).toEqual({
      kind: 'window',
      body: {
        expression: q.uncached.syntax.expression('sum(Duration)'),
        partition_by: [q.uncached.ident('ServiceName')],
        order_by: [q.uncached.sort(q.uncached.ident('Timestamp'))],
      },
    });
    const window = q.uncached.windowSpecification({
      partition_by: [q.uncached.ident('ServiceName')],
      order_by: [q.uncached.sort(q.uncached.ident('Timestamp'))],
    });
    expect(window).toEqual({
      kind: 'window_specification',
      body: {
        partition_by: [q.uncached.ident('ServiceName')],
        order_by: [q.uncached.sort(q.uncached.ident('Timestamp'))],
      },
    });
    expect(
      q.uncached.namedWindow(q.uncached.unqualifiedIdentifier('service_window'), window),
    ).toEqual({
      kind: 'named_window',
      body: { name: q.uncached.ident('service_window'), window },
    });
    expect(
      q.uncached.over(
        q.uncached.aggregate('sum', { expressions: [q.uncached.ident('Duration')] }),
        window,
      ),
    ).toEqual({
      kind: 'over',
      body: {
        expression: q.uncached.aggregate('sum', { expressions: [q.uncached.ident('Duration')] }),
        window,
      },
    });
    expect(
      q.uncached.over(
        q.uncached.call('rank'),
        q.uncached.windowReference(q.uncached.unqualifiedIdentifier('service_window')),
      ),
    ).toEqual({
      kind: 'over',
      body: {
        expression: q.uncached.call('rank'),
        window: { kind: 'window_reference', body: { name: q.uncached.ident('service_window') } },
      },
    });
    expect(
      q.uncached.groupingSets([
        [q.uncached.ident('ServiceName'), q.uncached.ident('StatusCode')],
        q.uncached.ident('ServiceName'),
        [],
        q.uncached.rollup([q.uncached.ident('HostName')]),
      ]),
    ).toEqual({
      kind: 'grouping_sets',
      body: {
        sets: [
          {
            kind: 'expressions',
            body: [q.uncached.ident('ServiceName'), q.uncached.ident('StatusCode')],
          },
          { kind: 'expressions', body: [q.uncached.ident('ServiceName')] },
          { kind: 'expressions', body: [] },
          {
            kind: 'rollup',
            body: { elements: [{ kind: 'expressions', body: [q.uncached.ident('HostName')] }] },
          },
        ],
      },
    });
    expect(
      q.uncached.rollup([
        q.uncached.ident('ServiceName'),
        [q.uncached.ident('HostName'), q.uncached.ident('ProcessId')],
      ]),
    ).toEqual({
      kind: 'rollup',
      body: {
        elements: [
          { kind: 'expressions', body: [q.uncached.ident('ServiceName')] },
          {
            kind: 'expressions',
            body: [q.uncached.ident('HostName'), q.uncached.ident('ProcessId')],
          },
        ],
      },
    });
    expect(q.uncached.cube([q.uncached.ident('Region'), q.uncached.ident('ServiceName')])).toEqual({
      kind: 'cube',
      body: {
        elements: [
          { kind: 'expressions', body: [q.uncached.ident('Region')] },
          { kind: 'expressions', body: [q.uncached.ident('ServiceName')] },
        ],
      },
    });
    expect(
      q.uncached.select({
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(q.uncached.ident('Duration')),
            q.uncached.unqualifiedIdentifier('Latency'),
          ),
        ],
        from: q.uncached.ident('spans'),
      }),
    ).toEqual({
      kind: 'select',
      body: {
        items: [
          {
            kind: 'aliased_select_item',
            body: {
              item: {
                kind: 'select_item',
                body: { expression: { kind: 'identifier', body: 'Duration' } },
              },
              alias: { kind: 'identifier', body: 'Latency' },
            },
          },
        ],
        from: { kind: 'identifier', body: 'spans' },
      },
    });
    expect(
      q.uncached.setOperation({
        left: q.uncached.values([[q.uncached.param('one', 1, 'int64')]]),
        operator: { union: {} },
        quantifier: { all: {} },
        right: q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.param('two', 2, 'int64'))],
        }),
      }),
    ).toEqual({
      kind: 'set_operation',
      body: {
        left: {
          kind: 'values',
          body: { rows: [{ expressions: [q.uncached.param('one', 1, 'int64')] }] },
        },
        operator: { union: {} },
        quantifier: { all: {} },
        right: q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.param('two', 2, 'int64'))],
        }),
      },
    });
  });
});

describe('isQueryExpressionNode', () => {
  test('accepts every expression variant a constructor builds', () => {
    const nodes = [
      q.uncached.param('p', 1, 'int64'),
      q.uncached.ident('a'),
      q.uncached.number(1),
      q.uncached.syntax.expression('a + 1'),
      q.uncached.timeInterval(q.uncached.number(60_000)),
      q.uncached.binary(q.uncached.ident('a'), { and: {} }, q.uncached.bool(true)),
      q.uncached.unary({ not: {} }, q.uncached.ident('a')),
      q.uncached.case({ branches: [{ when: q.uncached.bool(true), then: q.uncached.number(1) }] }),
      q.uncached.cast(q.uncached.ident('a'), 'int64'),
      q.uncached.interval(5, 'minute'),
      q.uncached.subscript(q.uncached.ident('a'), q.uncached.string('k')),
      q.uncached.row([q.uncached.ident('a')]),
      q.uncached.scalarSubquery(
        q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] }),
      ),
      q.uncached.call('lower', [q.uncached.ident('a')]),
      q.uncached.aggregate('count', { star: {} }),
      q.uncached.like(q.uncached.ident('a'), q.uncached.string('%x%')),
      q.uncached.in(q.uncached.ident('a'), { values: { expressions: [q.uncached.number(1)] } }),
      q.uncached.between(q.uncached.ident('a'), q.uncached.number(1), q.uncached.number(9)),
      q.uncached.isNull(q.uncached.ident('a')),
      q.uncached.over(
        q.uncached.aggregate('sum', { expressions: [q.uncached.ident('a')] }),
        q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
      ),
      q.uncached.window({
        expression: q.uncached.aggregate('sum', { expressions: [q.uncached.ident('a')] }),
      }),
      q.uncached.native(q.uncached.ident('a'), 'clickhouse'),
    ];
    expect(nodes.filter((node) => !isQueryExpressionNode(node))).toEqual([]);
  });

  test('rejects values that are not query expressions', () => {
    // Authored text and a `{ sql }` fragment are not nodes; a node key that is
    // not an expression (a relation, a WITH entry) is not one either.
    const rejected: unknown[] = [
      'count()',
      { sql: 'count()' },
      { sql: 'x', parameters: {} },
      ['count()', { desc: {} }],
      { as: { n: 'count()' } },
      {},
      null,
      42,
      q.uncached.select({ items: [q.uncached.selectStar()] }),
      q.uncached.cte(
        q.uncached.unqualifiedIdentifier('c'),
        q.uncached.select({ items: [q.uncached.selectStar()] }),
      ),
      q.uncached.sort(q.uncached.ident('a')),
    ];
    expect(rejected.filter((value) => isQueryExpressionNode(value))).toEqual([]);
  });

  test('distinguishes authored identifiers from query nodes', () => {
    expect(isQueryExpressionNode({ identifier: 'ServiceName' })).toBe(false);
  });
});

describe('queryNodeClass', () => {
  const select = q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] });
  const window = q.uncached.windowSpecification({ partition_by: [q.uncached.ident('a')] });
  /** One node of each class that `queryNodeClass` names. */
  const nodes = [
    q.cached.syntax.expression('a + 1'),
    q.uncached.placeholder('p', 'int64'),
    q.uncached.authored(q.uncached.ident('a'), '/expression'),
    q.uncached.param('p', 1, 'int64'),
    q.uncached.native(q.uncached.ident('a'), 'clickhouse'),
    q.uncached.ident('a'),
    q.uncached.ident(['db', 'a']),
    q.uncached.number(1),
    q.uncached.timeInterval(q.uncached.number(60_000)),
    q.uncached.cte(q.uncached.unqualifiedIdentifier('c'), select),
    q.uncached.cse(q.uncached.unqualifiedIdentifier('n'), q.uncached.number(1)),
    q.uncached.window({
      expression: q.uncached.aggregate('sum', { expressions: [q.uncached.ident('a')] }),
    }),
    window,
    q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
    q.uncached.namedWindow(q.uncached.unqualifiedIdentifier('w'), window),
    q.uncached.over(
      q.uncached.aggregate('sum', { expressions: [q.uncached.ident('a')] }),
      q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
    ),
    q.uncached.binary(q.uncached.ident('a'), { and: {} }, q.uncached.bool(true)),
    q.uncached.unary({ not: {} }, q.uncached.ident('a')),
    q.uncached.coalesce([q.uncached.ident('a'), q.uncached.number(0)]),
    q.uncached.case({ branches: [{ when: q.uncached.bool(true), then: q.uncached.number(1) }] }),
    q.uncached.cast(q.uncached.ident('a'), 'int64'),
    q.uncached.interval(5, 'minute'),
    q.uncached.subscript(q.uncached.ident('a'), q.uncached.string('k')),
    q.uncached.row([q.uncached.ident('a')]),
    q.uncached.scalarSubquery(select),
    q.uncached.call('lower', [q.uncached.ident('a')]),
    q.uncached.aggregate('count', { star: {} }),
    q.uncached.like(q.uncached.ident('a'), q.uncached.string('%x%')),
    q.uncached.in(q.uncached.ident('a'), { values: { expressions: [q.uncached.number(1)] } }),
    q.uncached.between(q.uncached.ident('a'), q.uncached.number(1), q.uncached.number(9)),
    q.uncached.isNull(q.uncached.ident('a')),
    q.uncached.selectItem(q.uncached.ident('a')),
    q.uncached.aliasedSelectItem(
      q.uncached.selectItem(q.uncached.ident('a')),
      q.uncached.unqualifiedIdentifier('b'),
    ),
    q.uncached.selectStar(),
    q.uncached.sort(q.uncached.ident('a')),
    q.uncached.rollup([q.uncached.ident('a')]).body.elements[0],
    q.uncached.groupingSets([[q.uncached.ident('a')]]),
    q.uncached.rollup([q.uncached.ident('a')]),
    q.uncached.cube([q.uncached.ident('a')]),
    q.uncached.aliasedRelation(q.uncached.ident('t'), q.uncached.unqualifiedIdentifier('x')),
    q.uncached.join({ cross: { left: q.uncached.ident('a'), right: q.uncached.ident('b') } }),
    select,
    q.uncached.values([[q.uncached.number(1)]]),
    q.uncached.setOperation({ left: select, operator: { union: {} }, right: select }),
  ];

  test('copies a node of each class into a node of the same class', () => {
    expect({
      classes: new Set(nodes.map((node) => node.constructor)).size,
      differentClass: nodes
        .filter((node) => {
          const copy = new (queryNodeClass(node.kind, node.body))(node.body);
          return copy.constructor !== node.constructor || copy.body !== node.body;
        })
        .map((node) => node.kind),
    }).toEqual({ classes: nodes.length, differentClass: [] });
  });

  test('refuses a kind without a node class', () => {
    expect(() => queryNodeClass('slot', {})).toThrow(TypeError);
    expect(() => queryNodeClass('toString', {})).toThrow(TypeError);
  });
});

class Count extends QueryMeasure {
  markInterned(mark: { value(value: unknown): void }): void {
    mark.value(this.operands);
  }

  readonly definition = { count: {} };

  get operands(): QueryExpressionNode[] {
    return [];
  }
}

/** `source >= start AND source < end`. */
function range(
  source: QueryExpressionNode,
  start: QueryExpressionNode,
  end: QueryExpressionNode,
): QueryExpressionNode {
  return q.uncached.binary(
    q.uncached.binary(source, { greater_than_or_equal: {} }, start),
    { and: {} },
    q.uncached.binary(source, { less_than: {} }, end),
  );
}

describe('QueryMacroNode.lower', () => {
  const context: LoweringContext = {
    catalogs: {
      macros: {
        ...new StructuralDialect().macros,
        timerange: ({ source, start, end }) => range(source, start, end),
      },
    },
  };

  test('returns the node that the lowering of the macro name builds from its operands', () => {
    const [source, start, end] = [
      q.uncached.ident('Timestamp'),
      q.uncached.number(0),
      q.uncached.number(1),
    ];
    expect(q.uncached.timerange(source, start, end).lower(context, q.uncached).structuralKey).toBe(
      range(source, start, end).structuralKey,
    );
  });

  test('lowers a closed macro on each call and keeps nothing', () => {
    const macro = q.uncached.timerange(
      q.uncached.ident('Timestamp'),
      q.uncached.number(0),
      q.uncached.number(1),
    );
    expect({
      closed: macro.closed,
      kept: macro.lower(context, q.uncached) === macro.lower(context, q.uncached),
    }).toEqual({
      closed: true,
      kept: false,
    });
  });

  test('throws for a measure', () => {
    expect(() => q.uncached.measure(new Count()).lower(context, q.uncached)).toThrow(
      'A measure must be lowered before it renders.',
    );
  });
});
