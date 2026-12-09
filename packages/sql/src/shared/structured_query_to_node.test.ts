import { describe, expect, test } from 'vitest';
import { q } from './query_node.ts';
import { structuredQueryToNode } from './structured_query_to_node.ts';

describe('structuredQueryToNode', () => {
  test('a bare from is a star select over a relation leaf', () => {
    expect(structuredQueryToNode({ from: 'spans' })).toEqual(
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.cached.syntax.relation('spans'),
      }),
    );
  });

  test('a materialized CTE entry lowers to a materialized CTE node', () => {
    expect(
      structuredQueryToNode({
        with: { ids: { cte: 'SELECT pid FROM processes', materialized: true } },
        from: 'ids',
      }),
    ).toEqual(
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('ids'),
              q.uncached.syntax.statement('SELECT pid FROM processes'),
              {
                materialized: true,
              },
            ),
          ],
        },
        items: [q.uncached.selectStar()],
        from: q.cached.syntax.relation('ids'),
      }),
    );
  });

  test('every clause lowers to its structural slot', () => {
    expect(
      structuredQueryToNode({
        with: { recent: { cte: 'SELECT * FROM spans WHERE Timestamp > now() - 3600' } },
        select: [
          'ServiceName',
          { as: { total: 'count()' } },
          { as: { p95: ['quantile(0.95)(Duration)', { over: { partition_by: 'ServiceName' } }] } },
        ],
        from: 'recent',
        as: 'r',
        left_join: {
          from: q.uncached.ident('services'),
          as: 's',
          using: 'ServiceName',
        },
        where: { sql: 'StatusCode = {code:String}', parameters: { code: 'Error' } },
        group_by: ['ServiceName', q.uncached.ident('http.status_code')],
        order_by: { by: { total: 'desc' } },
        limit: [10, 5],
      }),
    ).toEqual(
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('recent'),
              q.uncached.syntax.statement('SELECT * FROM spans WHERE Timestamp > now() - 3600'),
            ),
          ],
        },
        items: [
          q.uncached.selectItem(q.uncached.syntax.expression('ServiceName')),
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(q.uncached.syntax.expression('count()')),
            q.uncached.unqualifiedIdentifier('total'),
          ),
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(
              q.uncached.window({
                expression: q.uncached.syntax.expression('quantile(0.95)(Duration)'),
                partition_by: [q.uncached.syntax.expression('ServiceName')],
              }),
            ),
            q.uncached.unqualifiedIdentifier('p95'),
          ),
        ],
        from: q.uncached.join({
          left: {
            left: q.uncached.aliasedRelation(
              q.cached.syntax.relation('recent'),
              q.uncached.unqualifiedIdentifier('r'),
            ),
            right: q.uncached.aliasedRelation(
              q.uncached.ident('services'),
              q.uncached.unqualifiedIdentifier('s'),
            ),
            condition: { using: { columns: ['ServiceName'] } },
          },
        }),
        where: q.uncached.syntax.expression({
          sql: 'StatusCode = {code:String}',
          parameters: { code: 'Error' },
        }),
        group_by: [
          q.uncached.syntax.expression('ServiceName'),
          q.uncached.ident('http.status_code'),
        ],
        order_by: [q.uncached.sort(q.uncached.ident('total'), { direction: { desc: {} } })],
        fetch: { count: 10 },
        offset: 5,
      }),
    );
  });

  test('a nested select in from is the relation itself', () => {
    const inner = structuredQueryToNode({ from: 'spans' });
    expect(structuredQueryToNode({ from: inner }).body.from).toBe(inner);
  });

  test('a cross join carries no condition and a conditional join needs one', () => {
    expect(structuredQueryToNode({ from: 'a', cross_join: { from: 'b' } }).body.from).toEqual(
      q.uncached.join({
        cross: { left: q.cached.syntax.relation('a'), right: q.cached.syntax.relation('b') },
      }),
    );
    expect(() => structuredQueryToNode({ from: 'a', inner_join: { from: 'b' } })).toThrow(
      /requires an `on` or `using` condition/,
    );
  });

  test('aliases the `from` of a level without a join', () => {
    expect(structuredQueryToNode({ from: 'a', as: 'x' }).body.from).toEqual(
      q.uncached.aliasedRelation(
        q.cached.syntax.relation('a'),
        q.uncached.unqualifiedIdentifier('x'),
      ),
    );
  });

  test('a cse entry lowers to a WITH scalar binding', () => {
    expect(
      structuredQueryToNode({ with: { peak: { cse: 'max(Duration)' } }, from: 'spans' }).body.with,
    ).toEqual({
      entries: [
        q.uncached.cse(
          q.uncached.unqualifiedIdentifier('peak'),
          q.uncached.syntax.expression('max(Duration)'),
        ),
      ],
    });
  });

  test('a pre-built node in a value position lowers through as itself', () => {
    // Value positions accept a pre-built QueryExpressionNode alongside text.
    // The lowering routes each node through `valueNode` — it lands on the
    // corresponding SELECT-node slot verbatim, no fragment wrap.
    const eq = { equal: {} } as const;
    const wherePredicate = q.uncached.binary(
      q.uncached.ident('ServiceName'),
      eq,
      q.uncached.ident('b.ServiceName'),
    );
    const joinOn = q.uncached.binary(q.uncached.ident('a.id'), eq, q.uncached.ident('b.id'));
    const groupByDim = q.uncached.ident('http.method');
    const lowered = structuredQueryToNode({
      from: 'a',
      as: 'a',
      inner_join: { from: 'b', as: 'b', on: joinOn },
      where: wherePredicate,
      group_by: groupByDim,
    });
    expect(lowered.body.where).toBe(wherePredicate);
    expect(lowered.body.group_by?.elements).toEqual([groupByDim]);
    const from = lowered.body.from;
    if (from === undefined || !(from.kind === 'join') || !('inner' in from.body)) {
      throw new Error('expected an inner join');
    }
    expect(from.body.inner.condition).toEqual({ on: joinOn });
  });

  test('a map-form grouping_sets lowers to one GROUPING SETS node', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: ['count()'],
      group_by: {
        grouping_sets: {
          by_service: ['ServiceName'],
          total: [],
        },
      },
    });
    expect(lowered.body.group_by?.elements).toEqual([
      q.uncached.groupingSets([[q.uncached.syntax.expression('ServiceName')], []]),
    ]);
  });

  test('a positional grouping_sets keeps its author order', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: ['count()'],
      group_by: {
        grouping_sets: [['ServiceName', 'HostName'], ['ServiceName'], []],
      },
    });
    expect(lowered.body.group_by?.elements).toEqual([
      q.uncached.groupingSets([
        [q.uncached.syntax.expression('ServiceName'), q.uncached.syntax.expression('HostName')],
        [q.uncached.syntax.expression('ServiceName')],
        [],
      ]),
    ]);
  });

  test('a GROUPING() sentinel on the map form projects the set key via a bitmask CASE', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: [{ as: { grouping: { grouping: {} }, total: 'count()' } }],
      group_by: {
        grouping_sets: {
          by_service: ['ServiceName'],
          total: [],
        },
      },
    });
    // `ServiceName` is the only union dimension, so `GROUPING(ServiceName)`
    // is 0 for the `by_service` set and 1 for the grand-total set.
    const expected = q.uncached.case({
      operand: q.uncached.call('GROUPING', [q.uncached.syntax.expression('ServiceName')]),
      branches: [
        { when: q.uncached.number(0), then: q.uncached.string('by_service') },
        { when: q.uncached.number(1), then: q.uncached.string('total') },
      ],
    });
    expect(lowered.body.items[0]).toEqual(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(expected),
        q.uncached.unqualifiedIdentifier('grouping'),
      ),
    );
    expect(lowered.body.items[1]).toEqual(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.syntax.expression('count()')),
        q.uncached.unqualifiedIdentifier('total'),
      ),
    );
  });

  test('a GROUPING() sentinel on the positional form projects the set index as a string', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: [{ as: { grouping: { grouping: {} } } }, 'count()'],
      group_by: { grouping_sets: [['ServiceName'], []] },
    });
    const expected = q.uncached.case({
      operand: q.uncached.call('GROUPING', [q.uncached.syntax.expression('ServiceName')]),
      branches: [
        { when: q.uncached.number(0), then: q.uncached.string('0') },
        { when: q.uncached.number(1), then: q.uncached.string('1') },
      ],
    });
    expect(lowered.body.items[0]).toEqual(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(expected),
        q.uncached.unqualifiedIdentifier('grouping'),
      ),
    );
  });

  test('a GROUPING() sentinel as a bare select item lowers verbatim', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: [{ grouping: {} }, 'count()'],
      group_by: { grouping_sets: { a: ['ServiceName'], b: [] } },
    });
    expect(lowered.body.items[0]).toEqual(
      q.uncached.selectItem(
        q.uncached.case({
          operand: q.uncached.call('GROUPING', [q.uncached.syntax.expression('ServiceName')]),
          branches: [
            { when: q.uncached.number(0), then: q.uncached.string('a') },
            { when: q.uncached.number(1), then: q.uncached.string('b') },
          ],
        }),
      ),
    );
  });

  test('a GROUPING() sentinel on a single-dim-less set is a constant label', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: [{ as: { grouping: { grouping: {} } } }, 'count()'],
      group_by: { grouping_sets: { total: [] } },
    });
    expect(lowered.body.items[0]).toEqual(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.string('total')),
        q.uncached.unqualifiedIdentifier('grouping'),
      ),
    );
  });

  test('rejects duplicate grouping sets', () => {
    expect(() =>
      structuredQueryToNode({
        from: 'spans',
        select: [{ as: { grouping: { grouping: {} } } }],
        group_by: {
          grouping_sets: {
            a: ['ServiceName'],
            b: ['ServiceName'],
          },
        },
      }),
    ).toThrow(/sets `a` and `b` have the same dimensions/);
  });

  test('the placeholder without a grouping_sets clause is rejected', () => {
    expect(() =>
      structuredQueryToNode({
        from: 'spans',
        select: [{ as: { g: { grouping: {} } } }],
        group_by: 'ServiceName',
      }),
    ).toThrow(/`\{ grouping: \{\} \}` in a SELECT is only valid on/);
  });

  test('a placeholder wrapped in an OVER window is rejected', () => {
    // The cast bypasses the schema to exercise the runtime check.
    const windowedLabel = [{ grouping: {} }, { over: { partition_by: 'x' } }] as never;
    expect(() =>
      structuredQueryToNode({
        from: 'spans',
        select: [{ as: { g: windowedLabel } }],
        group_by: { grouping_sets: { a: ['x'], b: [] } },
      }),
    ).toThrow(/grouping-set label cannot carry an `OVER/);
  });

  test('does not rewrite an authored `GROUPING(<col>)` function call', () => {
    const lowered = structuredQueryToNode({
      from: 'spans',
      select: [{ as: { g: 'GROUPING(ServiceName)' } }],
      group_by: { grouping_sets: { a: ['ServiceName'], b: [] } },
    });
    expect(lowered.body.items[0]).toEqual(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.syntax.expression('GROUPING(ServiceName)')),
        q.uncached.unqualifiedIdentifier('g'),
      ),
    );
  });
});

describe('structuredQueryToNode — union levels', () => {
  const union = (left: unknown, right: unknown) =>
    q.uncached.setOperation({
      left: left as never,
      operator: { union: {} },
      quantifier: { all: {} },
      right: right as never,
    });

  test('two nested selects lower to one UNION ALL over them', () => {
    const a = structuredQueryToNode({ from: 'a' });
    const b = structuredQueryToNode({ from: 'b' });
    expect(structuredQueryToNode({ union_all: [a, b] })).toEqual(union(a, b));
  });

  test('a chain nests to the left, so the dialect renders a flat list', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((from) => structuredQueryToNode({ from }));
    expect(structuredQueryToNode({ union_all: [a!, b!, c!] })).toEqual(union(union(a, b), c));
  });

  test('a table expression arm contributes SELECT * over its relation', () => {
    const b = structuredQueryToNode({ from: 'b' });
    expect(structuredQueryToNode({ union_all: ['a', b] })).toEqual(
      union(
        q.uncached.select({
          items: [q.uncached.selectStar()],
          from: q.cached.syntax.relation('a'),
        }),
        b,
      ),
    );
  });

  test('with, order_by, and limit wrap the chain in a SELECT * over it', () => {
    const a = structuredQueryToNode({ from: 'a' });
    const b = structuredQueryToNode({ from: 'b' });
    expect(
      structuredQueryToNode({
        with: { recent: { cte: a } },
        union_all: [a, b],
        order_by: { by: { n: 'DESC' } },
        limit: 10,
      }),
    ).toEqual(
      q.uncached.select({
        with: { entries: [q.uncached.cte(q.uncached.unqualifiedIdentifier('recent'), a)] },
        items: [q.uncached.selectStar()],
        from: union(a, b),
        order_by: [q.uncached.sort(q.uncached.ident('n'), { direction: { desc: {} } })],
        fetch: { count: 10 },
      }),
    );
  });

  test('an arm carrying a WITH is scoped under a SELECT * of its own', () => {
    const a = structuredQueryToNode({ with: { spans: { cte: 'SELECT 1 AS n' } }, from: 'spans' });
    const b = structuredQueryToNode({ from: 'spans' });
    expect(structuredQueryToNode({ union_all: [a, b] })).toEqual(
      union(q.uncached.select({ items: [q.uncached.selectStar()], from: a }), b),
    );
  });

  test('rejects fewer than two arms', () => {
    expect(() => structuredQueryToNode({ union_all: ['a'] })).toThrow(/at least two arms/);
  });
});
