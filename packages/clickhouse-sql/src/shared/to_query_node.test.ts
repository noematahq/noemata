import { describe, expect, it } from 'vitest';
import {
  q,
  isQueryExpressionNode,
  type QueryExpressionNode,
  type QueryNode,
} from '@noemata/sql/query_node.ts';
import { view } from '@noemata/sql/native_form.ts';
import { parse, parseExpression } from './parser.ts';
import { renderQueryExpressionNode, renderQueryNode } from './render_query_node.ts';
import { toQueryExpressionNode, toQueryNode } from './to_query_node.ts';

/** Removes `native` wrappers recursively. */
function structure<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(structure) as T;
  }
  if (value !== null && typeof value === 'object') {
    if (isQueryExpressionNode(value) && value.kind === 'native') {
      return structure(value.body.node) as T;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, structure(child)]),
    ) as T;
  }
  return value;
}

/** Whether the reduction marked `node` as written in another spelling than the standard one. */
function marked(node: QueryExpressionNode | QueryNode): boolean {
  return node.kind === 'native';
}

describe('toQueryNode', () => {
  it('reduces the shared subset one-for-one', () => {
    expect(
      toQueryNode(
        parse(
          'WITH c AS (SELECT 1) SELECT DISTINCT a, sum(b) AS s, t.* FROM db.t AS t LEFT JOIN c ON t.id = c.id WHERE a > 1 AND NOT b GROUP BY a HAVING s > 0 ORDER BY s DESC NULLS LAST LIMIT 10 OFFSET 5',
        ),
        { build: q.cached },
      ),
    ).toEqual({
      gaps: [],
      node: q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('c'),
              q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number('1'))] }),
            ),
          ],
        },
        quantifier: { distinct: {} },
        items: [
          q.uncached.selectItem(q.uncached.ident('a')),
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(
              q.uncached.aggregate('sum', { expressions: [q.uncached.ident('b')] }),
            ),
            q.uncached.unqualifiedIdentifier('s'),
          ),
          q.uncached.selectStar(q.uncached.ident('t')),
        ],
        from: q.uncached.join({
          left: {
            left: q.uncached.aliasedRelation(
              q.uncached.ident(['db', 't']),
              q.uncached.unqualifiedIdentifier('t'),
            ),
            right: q.uncached.ident('c'),
            condition: {
              on: q.uncached.binary(
                q.uncached.ident(['t', 'id']),
                { equal: {} },
                q.uncached.ident(['c', 'id']),
              ),
            },
          },
        }),
        where: q.uncached.binary(
          q.uncached.binary(q.uncached.ident('a'), { greater_than: {} }, q.uncached.number('1')),
          { and: {} },
          q.uncached.unary({ not: {} }, q.uncached.ident('b')),
        ),
        group_by: [q.uncached.ident('a')],
        having: q.uncached.binary(
          q.uncached.ident('s'),
          { greater_than: {} },
          q.uncached.number('0'),
        ),
        order_by: [
          q.uncached.sort(q.uncached.ident('s'), { direction: { desc: {} }, nulls: { last: {} } }),
        ],
        offset: 5,
        fetch: { count: 10 },
      }),
    });
  });

  it.each(['week', 'millisecond'] as const)(
    'retains %s intervals through parsing and lowering',
    (unit) => {
      const node = q.uncached.interval(7, unit);
      const { sql } = renderQueryExpressionNode(node);
      expect(structure(toQueryExpressionNode(parseExpression(sql), { build: q.cached }))).toEqual({
        node,
        gaps: [],
      });
    },
  );

  it('reduces every literal kind to the literal node', () => {
    expect(
      structure(
        toQueryExpressionNode(parseExpression("f(1.10, 'it''s', true, NULL)"), { build: q.cached }),
      ),
    ).toEqual({
      gaps: [],
      node: q.uncached.call('f', [
        q.uncached.number('1.10'),
        q.uncached.string("it's"),
        q.uncached.bool(true),
        q.uncached.null(),
      ]),
    });
  });

  it('reduces expressions the IR has a shape for', () => {
    expect(
      toQueryExpressionNode(
        parseExpression(
          "x IN (1, 2) AND y NOT LIKE 'a%' AND z IS NULL AND w BETWEEN 1 AND 2 AND arr[1] = CAST(v AS String) AND (SELECT 1) = 1 AND count(*) FILTER (WHERE c) OVER (PARTITION BY p) > 0",
        ),
        { build: q.cached },
      ).node,
    ).toEqual(
      q.uncached.binary(
        q.uncached.binary(
          q.uncached.binary(
            q.uncached.binary(
              q.uncached.binary(
                q.uncached.binary(
                  q.uncached.in(q.uncached.ident('x'), {
                    values: { expressions: [q.uncached.number('1'), q.uncached.number('2')] },
                  }),
                  { and: {} },
                  q.uncached.like(q.uncached.ident('y'), q.uncached.string('a%'), {
                    negated: true,
                  }),
                ),
                { and: {} },
                q.uncached.isNull(q.uncached.ident('z')),
              ),
              { and: {} },
              q.uncached.between(
                q.uncached.ident('w'),
                q.uncached.number('1'),
                q.uncached.number('2'),
              ),
            ),
            { and: {} },
            q.uncached.binary(
              q.uncached.subscript(q.uncached.ident('arr'), q.uncached.number('1')),
              { equal: {} },
              q.uncached.cast(q.uncached.ident('v'), 'string'),
            ),
          ),
          { and: {} },
          q.uncached.binary(
            q.uncached.scalarSubquery(
              q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number('1'))] }),
            ),
            { equal: {} },
            q.uncached.number('1'),
          ),
        ),
        { and: {} },
        q.uncached.binary(
          q.uncached.over(
            q.uncached.aggregate('count', { star: {} }, { filter: q.uncached.ident('c') }),
            q.uncached.windowSpecification({ partition_by: [q.uncached.ident('p')] }),
          ),
          { greater_than: {} },
          q.uncached.number('0'),
        ),
      ),
    );
  });

  it('reduces both spellings of the null-safe comparisons to their operators', () => {
    expect(
      toQueryExpressionNode(
        parseExpression('a IS NOT DISTINCT FROM b AND a <=> c AND a IS DISTINCT FROM d'),
        { build: q.cached },
      ).node,
    ).toEqual(
      q.uncached.binary(
        q.uncached.binary(
          q.uncached.binary(
            q.uncached.ident('a'),
            { is_not_distinct_from: {} },
            q.uncached.ident('b'),
          ),
          { and: {} },
          q.uncached.binary(
            q.uncached.ident('a'),
            { is_not_distinct_from: {} },
            q.uncached.ident('c'),
          ),
        ),
        { and: {} },
        q.uncached.binary(q.uncached.ident('a'), { is_distinct_from: {} }, q.uncached.ident('d')),
      ),
    );
  });

  it('reads the -If and -Distinct combinators as the filter and the quantifier', () => {
    const read = (sql: string) =>
      structure(toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node);
    const distinctCount = q.uncached.aggregate('count', {
      expressions: [q.uncached.ident('x')],
      quantifier: { distinct: {} },
    });
    expect(read('countDistinct(x)')).toEqual(distinctCount);
    expect(read('count(DISTINCT x)')).toEqual(distinctCount);
    expect(read('countDistinctIf(x, c)')).toEqual(
      q.uncached.aggregate(
        'count',
        { expressions: [q.uncached.ident('x')], quantifier: { distinct: {} } },
        { filter: q.uncached.ident('c') },
      ),
    );
    expect(read('avgOrNullIf(x, c)')).toEqual(
      q.uncached.aggregate(
        'avgOrNull',
        { expressions: [q.uncached.ident('x')] },
        { filter: q.uncached.ident('c') },
      ),
    );
    // `-OrDefault` wraps the filtered call, so its filter applies to the outer call.
    expect(read('avgIfOrDefault(x, c)')).toEqual(
      q.uncached.aggregate('avgIfOrDefault', {
        expressions: [q.uncached.ident('x'), q.uncached.ident('c')],
      }),
    );
  });

  it('reads if, multiIf and ifNull as CASE and coalesce, and conversions as calls', () => {
    const read = (sql: string) =>
      structure(toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node);
    const spelled = (sql: string) =>
      marked(toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node);
    expect(read("if(v > 1, 'a', 'b')")).toEqual(
      q.uncached.case({
        branches: [
          {
            when: q.uncached.binary(
              q.uncached.ident('v'),
              { greater_than: {} },
              q.uncached.number('1'),
            ),
            then: q.uncached.string('a'),
          },
        ],
        else: q.uncached.string('b'),
      }),
    );
    expect(read('multiIf(a, 1, b, 2, 3)')).toEqual(
      q.uncached.case({
        branches: [
          { when: q.uncached.ident('a'), then: q.uncached.number('1') },
          { when: q.uncached.ident('b'), then: q.uncached.number('2') },
        ],
        else: q.uncached.number('3'),
      }),
    );
    expect(read('ifNull(a, 0)')).toEqual(
      q.uncached.coalesce([q.uncached.ident('a'), q.uncached.number('0')]),
    );
    // A conversion returns NULL for a NULL operand, where `CAST` fails.
    for (const conversion of ['toFloat64', 'toString', 'toInt64', 'toUInt32', 'toDate']) {
      expect(read(`${conversion}(x)`)).toEqual(
        q.uncached.call(conversion, [q.uncached.ident('x')]),
      );
    }
    expect(read('toDateTime64(x, 3)')).toEqual(
      q.uncached.call('toDateTime64', [q.uncached.ident('x'), q.uncached.number('3')]),
    );
    // A spelling that is not the standard one of its shape is marked as native.
    expect(spelled("if(v > 1, 'a', 'b')")).toBe(true);
    expect(spelled('toFloat64(x)')).toBe(false);
    expect(spelled("CASE WHEN v > 1 THEN 'a' ELSE 'b' END")).toBe(false);
    // A call with an arity the shape has no field for keeps its name.
    expect(read('if(a, b)')).toEqual(
      q.uncached.call('if', [q.uncached.ident('a'), q.uncached.ident('b')]),
    );
    expect(read('multiIf(a, 1, 2, 3)')).toEqual(
      q.uncached.call('multiIf', [
        q.uncached.ident('a'),
        q.uncached.number('1'),
        q.uncached.number('2'),
        q.uncached.number('3'),
      ]),
    );
    expect(read("toDateTime(x, 'UTC')")).toEqual(
      q.uncached.call('toDateTime', [q.uncached.ident('x'), q.uncached.string('UTC')]),
    );
    expect(read('toDateTime64(x, 6)')).toEqual(
      q.uncached.call('toDateTime64', [q.uncached.ident('x'), q.uncached.number('6')]),
    );
  });

  it.each(['MULTIIF', 'multiif', 'MultiIf', 'TOFLOAT64', 'tostring'])(
    'preserves case-sensitive function names: %s',
    (name) => {
      const args =
        name.toLowerCase() === 'multiif'
          ? [q.uncached.ident('a'), q.uncached.number('1'), q.uncached.number('0')]
          : [q.uncached.ident('a')];
      const sql = name.toLowerCase() === 'multiif' ? `${name}(a, 1, 0)` : `${name}(a)`;
      expect(
        structure(toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node),
      ).toEqual(q.uncached.call(name, args));
    },
  );

  it.each(['IF', 'If', 'IFNULL', 'IfNull'])(
    'reduces case-insensitive function names: %s',
    (name) => {
      const conditional = name.toLowerCase() === 'if';
      const sql = conditional ? `${name}(a, 1, 0)` : `${name}(a, 0)`;
      expect(
        structure(toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node),
      ).toEqual(
        conditional
          ? q.uncached.case({
              branches: [{ when: q.uncached.ident('a'), then: q.uncached.number('1') }],
              else: q.uncached.number('0'),
            })
          : q.uncached.coalesce([q.uncached.ident('a'), q.uncached.number('0')]),
      );
    },
  );

  it('marks a discarded spelling as native and keeps the standard one unmarked', () => {
    const read = (sql: string) =>
      toQueryExpressionNode(parseExpression(sql), { build: q.cached }).node;
    // Noncanonical spellings are wrapped as native nodes.
    expect(marked(read('equals(a, b)'))).toBe(true);
    expect(view(read('equals(a, b)'))).toEqual(
      q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.ident('b')),
    );
    expect(marked(read('a = b'))).toBe(false);
    expect(marked(read('and(a, b, c)'))).toBe(true);
    // The parser represents `not(a)` as the operator expression `NOT (a)`.
    expect(marked(read('not(a)'))).toBe(false);
    expect(marked(read('a % b'))).toBe(true);
    expect(view(read('a % b'))).toEqual(
      q.uncached.call('modulo', [q.uncached.ident('a'), q.uncached.ident('b')]),
    );
    expect(marked(read('count(DISTINCT x)'))).toBe(true);
    expect(marked(read('countDistinct(x)'))).toBe(false);
    expect(marked(read('count(x) FILTER (WHERE c)'))).toBe(true);
    expect(marked(read('countIf(x, c)'))).toBe(false);
    expect(marked(read('count(*)'))).toBe(true);
    // A distinct star has no IR shape, so it stays text and shares no node with `count(*)`.
    expect(read('count(DISTINCT *)')).toEqual(q.cached.syntax.expression('count(DISTINCT *)'));
    expect(read('countDistinct(*)')).toEqual(q.cached.syntax.expression('countDistinct(*)'));
    expect(marked(read('count(*)'))).toBe(true);
    expect(marked(read('count()'))).toBe(false);
    expect(marked(read("'it''s'"))).toBe(true);
    expect(marked(read("'it\\'s'"))).toBe(false);
    expect(marked(read('lower(a)'))).toBe(false);
    // The wrapper's children are reduced like any other: a wrapper never hides a gap.
    const nested = read('equals(any(x) IGNORE NULLS, 1)');
    expect(structure(nested)).toEqual(
      q.uncached.binary(
        q.cached.syntax.expression('any(x) IGNORE NULLS'),
        { equal: {} },
        q.uncached.number('1'),
      ),
    );
  });

  it('reads a parametric aggregate with its combinators and prints it in function form', () => {
    const read = (sql: string) => toQueryExpressionNode(parseExpression(sql), { build: q.cached });
    const quantile = (options: Parameters<typeof q.uncached.aggregate>[2]) =>
      q.uncached.aggregate(
        'quantile',
        { expressions: [q.uncached.ident('x')] },
        {
          parameters: [q.uncached.number('0.95')],
          ...options,
        },
      );
    expect({
      plain: structure(read('quantile(0.95)(x)').node),
      filtered: structure(read('quantileIf(0.95)(x, c)').node),
      distinct: structure(read('topKDistinct(3)(x)').node),
      several: structure(read('quantiles(0.5, 0.9)(x)').node),
      empty: structure(read('uniqUpTo()(x)').node),
    }).toEqual({
      plain: quantile({}),
      filtered: quantile({ filter: q.uncached.ident('c') }),
      distinct: q.uncached.aggregate(
        'topK',
        { expressions: [q.uncached.ident('x')], quantifier: { distinct: {} } },
        { parameters: [q.uncached.number('3')] },
      ),
      several: q.uncached.aggregate(
        'quantiles',
        { expressions: [q.uncached.ident('x')] },
        { parameters: [q.uncached.number('0.5'), q.uncached.number('0.9')] },
      ),
      empty: q.uncached.aggregate(
        'uniqUpTo',
        { expressions: [q.uncached.ident('x')] },
        { parameters: [] },
      ),
    });
    for (const [sql, printed] of [
      ['quantile(0.95)(x)', 'quantile(0.95)(x)'],
      ['quantileIf(0.95)(x, c)', 'quantileIf(0.95)(x, c)'],
      ['topKDistinct(3)(x)', 'topKDistinct(3)(x)'],
      ['groupArray(10)(x) OVER (PARTITION BY p)', 'groupArray(10)(x) OVER (PARTITION BY p)'],
      // Standard combinator syntax prints in ClickHouse function form.
      ['quantile(0.5)(DISTINCT x) FILTER (WHERE y)', 'quantileDistinctIf(0.5)(x, y)'],
    ] as const) {
      const { node, gaps } = read(sql);
      expect({ sql: renderQueryExpressionNode(node).sql, gaps }).toEqual({
        sql: printed,
        gaps: [],
      });
    }
  });

  it('carries what the IR cannot express as text at the nearest opaque position', () => {
    expect(
      toQueryExpressionNode(parseExpression('round(myFunction(0.5)(x)) + 1'), { build: q.cached }),
    ).toEqual({
      node: q.uncached.binary(
        q.uncached.call('round', [q.cached.syntax.expression('myFunction(0.5)(x)')]),
        { add: {} },
        q.uncached.number('1'),
      ),
      gaps: [{ kind: 'parametric function', sql: 'myFunction(0.5)(x)' }],
    });
    expect(
      toQueryNode(parse('SELECT a FROM t FINAL ARRAY JOIN arr WHERE b'), { build: q.cached }),
    ).toEqual({
      node: q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.cached.syntax.fromClause('t FINAL ARRAY JOIN arr'),
        where: q.uncached.ident('b'),
      }),
      gaps: [{ kind: 'ARRAY JOIN', sql: 't FINAL ARRAY JOIN arr' }],
    });
    expect(
      toQueryNode(parse('SELECT a FROM t PREWHERE p LIMIT 1 BY a'), { build: q.cached }),
    ).toEqual({
      node: q.cached.syntax.statement('SELECT a FROM t PREWHERE p LIMIT 1 BY a'),
      gaps: [{ kind: 'PREWHERE', sql: 'SELECT a FROM t PREWHERE p LIMIT 1 BY a' }],
    });
  });

  it('reduces a table function call in FROM to a table function node', () => {
    const sql =
      "SELECT count() FROM clusterAllReplicas(_cluster_name, merge('system', '^query_log$')) AS q WHERE q.type = 2";
    const { node, gaps } = toQueryNode(parse(sql), { build: q.cached });
    expect(gaps).toEqual([]);
    expect(node).toEqual(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.aggregate('count', { star: {} }))],
        from: q.uncached.aliasedRelation(
          q.uncached.tableFunction('clusterAllReplicas', [
            q.uncached.ident('_cluster_name'),
            q.uncached.call('merge', [
              q.uncached.string('system'),
              q.uncached.string('^query_log$'),
            ]),
          ]),
          q.uncached.unqualifiedIdentifier('q'),
        ),
        where: q.uncached.binary(
          q.uncached.ident(['q', 'type']),
          { equal: {} },
          q.uncached.number('2'),
        ),
      }),
    );
    expect(renderQueryNode(node, undefined).sql).toBe(sql);
  });

  it('keeps a table function call with FINAL as relation text', () => {
    expect(toQueryNode(parse('SELECT * FROM merge(db, t) FINAL'), { build: q.cached })).toEqual({
      node: q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.cached.syntax.relation('merge(db, t) FINAL'),
      }),
      gaps: [{ kind: 'FINAL or SAMPLE', sql: 'merge(db, t) FINAL' }],
    });
  });

  it('keeps a row count above 2^53 as its text', () => {
    const { node } = toQueryNode(
      parse('SELECT a FROM t LIMIT 18446744073709551615 OFFSET 9007199254740993'),
      { build: q.cached },
    );
    expect(node).toEqual(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.uncached.ident('t'),
        offset: q.cached.syntax.expression('9007199254740993'),
        fetch: { count: q.cached.syntax.expression('18446744073709551615') },
      }),
    );
    expect(renderQueryNode(node, undefined).sql).toBe(
      'SELECT a FROM t LIMIT 9007199254740993, 18446744073709551615',
    );
  });

  it('reads AS MATERIALIZED as the materialized flag of a WITH entry', () => {
    const body = q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number('1'))] });
    expect(
      toQueryNode(parse('WITH c (x) AS MATERIALIZED (SELECT 1), d AS (SELECT 1) SELECT x FROM c'), {
        build: q.cached,
      }),
    ).toEqual({
      gaps: [],
      node: q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(q.uncached.unqualifiedIdentifier('c'), body, {
              columns: ['x'],
              materialized: true,
            }),
            q.uncached.cte(q.uncached.unqualifiedIdentifier('d'), body),
          ],
        },
        items: [q.uncached.selectItem(q.uncached.ident('x'))],
        from: q.uncached.ident('c'),
      }),
    });
  });

  it('nests a flat set operation and keeps a derived table with an alias', () => {
    expect(
      toQueryNode(parse('SELECT 1 FROM (SELECT 2 UNION ALL SELECT 3 EXCEPT SELECT 4) AS d'), {
        build: q.cached,
      }).node,
    ).toEqual(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.number('1'))],
        from: q.uncached.aliasedRelation(
          q.uncached.setOperation({
            left: q.uncached.setOperation({
              left: q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number('2'))] }),
              operator: { union: {} },
              quantifier: { all: {} },
              right: q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number('3'))] }),
            }),
            operator: { except: {} },
            right: q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number('4'))] }),
          }),
          q.uncached.unqualifiedIdentifier('d'),
        ),
      }),
    );
  });
});
