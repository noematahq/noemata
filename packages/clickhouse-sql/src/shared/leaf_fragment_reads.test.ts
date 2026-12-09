import { describe, expect, it } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type ParseCount,
} from '@noemata/sql/node_accounting.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { q, type QueryBuilder, type QueryNode } from '@noemata/sql/query_node.ts';
import { entriesKeepingAST, releasedKeptAST } from '@noemata/sql/testing/kept_ast_entries.ts';
import { renderQueryNode } from './render_query_node.ts';

/**
 * Statements with a text leaf that its parent reads in part: a relation that
 * takes the alias of the node around it, a derived table that a join names,
 * a call that takes the window of the node around it, grouping elements, and
 * names. Each text holds `leaf_reads`, which no other test parses.
 */
function statements(b: QueryBuilder): Record<string, QueryNode> {
  const name = (text: string) => b.unqualifiedIdentifier(text);
  const from = (relation: QueryNode, items: QueryNode[] = [b.selectStar()]) =>
    b.select({ items: items as never, from: relation as never });
  const window = b.windowSpecification({ partition_by: [b.ident('k')] });
  const grouped = (elements: QueryNode[]) =>
    b.select({
      items: [b.selectItem(b.call('count', []))],
      from: b.ident('leaf_reads'),
      group_by: b.groupBy(elements as never),
    });
  return {
    aliasedTable: from(b.aliasedRelation(b.syntax.relation('db.leaf_reads FINAL'), name('e'))),
    aliasedTableFunction: from(
      b.aliasedRelation(
        b.syntax.relation({
          sql: 'leaf_reads({n:UInt64}, {n:UInt64} + {m:UInt64})',
          parameters: { n: 3, m: 4 },
        }),
        name('f'),
      ),
    ),
    aliasedDerived: from(
      b.aliasedRelation(
        b.syntax.relation({
          sql: '(SELECT a FROM leaf_reads WHERE a > {low:Int64})',
          parameters: { low: 1 },
        }),
        name('d'),
      ),
    ),
    derivedInJoin: from(
      b.join({
        cross: {
          left: b.syntax.relation({
            sql: '(SELECT a FROM leaf_reads WHERE a < {high:Int64})',
            parameters: { high: 2 },
          }),
          right: b.aliasedRelation(b.ident('t'), name('u')),
        },
      }),
    ),
    scopedDerivedInJoin: b.select({
      items: [b.selectStar()],
      from: b.join({
        cross: {
          left: b.syntax.relation('(SELECT {_n:String} AS leaf_reads_scoped)'),
          right: b.aliasedRelation(b.ident('t'), name('u')),
        },
      }),
      context: { parameters: { suffix: '_1', names: ['_n'] } },
    }),
    windowedCalls: from(b.ident('leaf_reads'), [
      b.selectItem(
        b.over(
          b.syntax.expression({
            sql: 'quantile({p:Float64})(leaf_reads_a + {p:Float64})',
            parameters: { p: 0.5 },
          }),
          window,
        ),
      ),
      b.selectItem(b.over(b.syntax.expression('leaf_reads_x AND leaf_reads_y'), window)),
    ]),
    rollup: grouped([b.syntax.groupingElement('ROLLUP(leaf_reads_a, c)')]),
    groupingSets: grouped([b.syntax.groupingElement('GROUPING SETS ((leaf_reads_a), (c))')]),
    soleElement: grouped([b.syntax.groupingElement('toStartOfHour(leaf_reads_ts)')]),
    elements: grouped([
      b.ident('a'),
      b.syntax.groupingElement({ sql: 'leaf_reads_b + {n:Int64}', parameters: { n: 1 } }),
    ]),
    names: from(b.syntax.name('db.leaf_reads_named'), [
      b.selectItem(b.syntax.name('leaf_reads_named.col') as never),
    ]),
  };
}

/** The text and the values that each of `nodes` renders, by its name. */
function renderAll(nodes: Record<string, QueryNode>, interning: QueryInterningTable): unknown {
  return Object.fromEntries(
    Object.entries(nodes).map(([name, node]) => {
      const { sql, parameters } = renderQueryNode(node, { interning });
      return [name, parameters === undefined ? { sql } : { sql, parameters }];
    }),
  );
}

/** The parses `run` records, by position. */
function parsesOf(run: () => void): ParseCount[] {
  const accounting = enableNodeAccounting();
  try {
    run();
    return accounting.report().parses;
  } finally {
    disableNodeAccounting();
  }
}

describe('partial reads of a text leaf', () => {
  it('parses a text once for two renders and prints the text of an uncached leaf, also after a release', () => {
    using store = q.table();
    const uncached = statements(q.uncached);
    const cached = statements(store.cached);
    let expected: unknown;
    let first: unknown;
    let second: unknown;
    const uncachedParses = parsesOf(() => {
      expected = renderAll(uncached, q.process);
      renderAll(uncached, q.process);
    });
    const cachedParses = parsesOf(() => {
      first = renderAll(cached, store);
      second = renderAll(cached, store);
    });
    const keeping = entriesKeepingAST(store, 'clickhouse');
    const mark = store.mark();
    mark.value([]);
    store.release(mark);
    const released = releasedKeptAST(store, 'clickhouse', keeping);
    const afterRelease = renderAll(cached, store);
    expect({ first, second, afterRelease, released }).toEqual({
      first: expected,
      second: expected,
      afterRelease: expected,
      released: { released: keeping.length, stillKeeping: 0 },
    });
    expect({ cachedParses, uncachedParses }).toEqual({
      // The first render parses each text and keeps its fragment, which the second render reads.
      cachedParses: [
        { position: 'relation', parses: 5, repeats: 0 },
        { position: 'grouping_element', parses: 4, repeats: 0 },
        { position: 'expression', parses: 2, repeats: 0 },
        { position: 'name', parses: 2, repeats: 0 },
      ],
      // An uncached syntax keeps the fragment of its one parse on the instance, which the second render reads.
      uncachedParses: [
        { position: 'relation', parses: 5, repeats: 0 },
        { position: 'grouping_element', parses: 4, repeats: 0 },
        { position: 'expression', parses: 2, repeats: 0 },
        { position: 'name', parses: 2, repeats: 0 },
      ],
    });
    expect(expected).toEqual({
      aliasedTable: { sql: 'SELECT * FROM db.leaf_reads AS e FINAL' },
      aliasedTableFunction: {
        sql: 'SELECT * FROM leaf_reads({qp0:UInt64}, {qp0:UInt64} + {qp1:UInt64}) AS f',
        parameters: { qp0: 3, qp1: 4 },
      },
      aliasedDerived: {
        sql: 'SELECT * FROM (SELECT a FROM leaf_reads WHERE a > {qp0:Int64}) AS d',
        parameters: { qp0: 1 },
      },
      derivedInJoin: {
        sql: 'SELECT * FROM (SELECT a FROM leaf_reads WHERE a < {qp0:Int64}) AS __subquery_1 CROSS JOIN t AS u',
        parameters: { qp0: 2 },
      },
      scopedDerivedInJoin: {
        sql: 'SELECT * FROM (SELECT {_n_1:String} AS leaf_reads_scoped) AS __subquery_1 CROSS JOIN t AS u',
      },
      windowedCalls: {
        sql: 'SELECT quantile({qp0:Float64})(leaf_reads_a + {qp0:Float64}) OVER (PARTITION BY k), and(leaf_reads_x, leaf_reads_y) OVER (PARTITION BY k) FROM leaf_reads',
        parameters: { qp0: 0.5 },
      },
      rollup: { sql: 'SELECT count() FROM leaf_reads GROUP BY leaf_reads_a, c WITH ROLLUP' },
      groupingSets: {
        sql: 'SELECT count() FROM leaf_reads GROUP BY GROUPING SETS ((leaf_reads_a), (c))',
      },
      soleElement: { sql: 'SELECT count() FROM leaf_reads GROUP BY toStartOfHour(leaf_reads_ts)' },
      elements: {
        sql: 'SELECT count() FROM leaf_reads GROUP BY a, leaf_reads_b + {qp0:Int64}',
        parameters: { qp0: 1 },
      },
      names: { sql: 'SELECT leaf_reads_named.col FROM db.leaf_reads_named' },
    });
  });
});
