import { describe, expect, test } from 'vitest';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { q, type QueryNode, type QueryRenderContext } from '@noemata/sql/query_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { lowerNodeQuery } from '../../../../testing/node_query_sql.ts';
import { NODE_QUERY_SOURCE, StructuredNodeQueryNode } from './node_query.ts';

const OUTER = queryTemplate(
  'statement',
  { from: 'statement', context: 'context' },
  ({ from, context }, tq) => tq.select({ items: [tq.selectStar()], from, context }),
);
const INNER = queryTemplate('statement', { context: 'context' }, ({ context }, tq) =>
  tq.select({ items: [tq.selectStar()], from: q.uncached.ident('events'), context }),
);

const THRESHOLDED = queryTemplate(
  'statement',
  { threshold: 'number', context: 'context' },
  ({ threshold, context }, tq) =>
    tq.select({
      items: [tq.selectStar()],
      from: q.uncached.ident('events'),
      where: tq.binary(q.uncached.ident('value'), { greater_than: {} }, threshold),
      context,
    }),
);

const END = Date.parse('2026-11-04T12:00:00Z');
const AMBIENT = {
  timezone: 'UTC' as const,
  roundTimerange: false,
  timerange: { start: END - 60_000, end: END },
};

/** A select over a nested level whose window is the trailing hour. */
const query = new StructuredNodeQueryNode({
  levels: [
    { tag: 'query', options: {}, parent: null },
    {
      tag: 'query',
      options: { transform: { window: { value: 1, unit: 'hours' } } },
      parent: 0,
    },
  ],
  settings: { clickhouse: { join_use_nulls: 1 } },
  statement: ([outer, inner]) =>
    OUTER.bind({ from: INNER.bind({ context: inner }), context: outer }),
});

describe('lowerNodeQuery', () => {
  test('binds the context each level resolves against the ambient window', () => {
    const lowered = lowerNodeQuery(query, AMBIENT, testDialect);
    const contexts: Array<QueryRenderContext | undefined> = [];
    const visit = (bound: QueryNode | undefined): void => {
      const node = bound === undefined ? undefined : invocationRoot(bound);
      if (node?.kind === 'select') {
        contexts.push(node.body.context);
        visit(node.body.from);
      }
    };
    visit(lowered.node);
    // Each level's node names its level, and the run's context carries each level's values.
    expect(contexts).toEqual([{ level: 0 }, { level: 1 }]);
    const root = { timerange: AMBIENT.timerange, timezone: 'UTC' };
    expect(lowered.context).toEqual({
      ...root,
      levels: [root, { ...root, transform: { window: { value: 1, unit: 'hours' } } }],
    });
    expect(lowered.settings).toEqual({ clickhouse: { join_use_nulls: 1 } });
  });

  test('rebinds only the levels when the window moves', () => {
    const first = lowerNodeQuery(query, AMBIENT, testDialect).node;
    const later = lowerNodeQuery(
      query,
      { ...AMBIENT, timerange: { start: END, end: END + 60_000 } },
      testDialect,
    ).node;
    expect(later).not.toBe(first);
    /** The table the nested level reads. */
    const relation = (bound: QueryNode): QueryNode | undefined => {
      const node = invocationRoot(bound);
      const nested = node.kind === 'select' ? node.body.from : undefined;
      const inner = nested === undefined ? undefined : invocationRoot(nested);
      return inner?.kind === 'select' ? inner.body.from : undefined;
    };
    expect(relation(later)).toBeDefined();
    expect(relation(later)).toBe(relation(first));
  });
});

describe('StructuredNodeQueryNode.runWalk', () => {
  test('binds the driving relation, then the run tables, then the own tables', () => {
    const table = expr('@expr/literal', 'table');
    const source = expr('@expr/literal', 'source');
    const prior = expr('@expr/literal', 'prior');
    const step = new StructuredNodeQueryNode({
      levels: query.queryLevels,
      statement: query.statement,
      tables: [['table', table]],
    });
    const run = { tables: [['prior', prior] as const] };
    const walk = step.runWalk(run, source);
    expect(walk.tableBindings).toEqual([
      [NODE_QUERY_SOURCE, source],
      ['prior', prior],
      ['table', table],
    ]);
    expect(walk.reconstruct([])).toBe(run);
  });
});

describe('a node query run', () => {
  /** A select over `events` whose level window and threshold each run chooses. */
  const thresholded = new StructuredNodeQueryNode<{ threshold: number }>({
    levels: [{ tag: 'query', options: {}, parent: null }],
    statement: ([context], { threshold }) =>
      THRESHOLDED.bind({ threshold: q.uncached.number(threshold), context }),
  });

  test('reads its level options and arguments beside the shared node', () => {
    const run = (threshold: number, hours: number) =>
      lowerNodeQuery(
        {
          query: thresholded,
          options: [{ transform: { window: { value: hours, unit: 'hours' } } }],
          arguments: { threshold },
        },
        AMBIENT,
        testDialect,
      );
    const first = run(1, 1);
    const second = run(2, 5);
    expect([first, second].map(({ node }) => testDialect.render(node).sql)).toEqual([
      'SELECT * FROM events WHERE value > 1',
      'SELECT * FROM events WHERE value > 2',
    ]);
    expect([first, second].map(({ context }) => context.transform)).toEqual([
      { window: { value: 1, unit: 'hours' } },
      { window: { value: 5, unit: 'hours' } },
    ]);
  });

  test('rejects options for more levels than the query has', () => {
    expect(() => lowerNodeQuery({ query, options: [{}, {}, {}] }, AMBIENT, testDialect)).toThrow(
      TypeError,
    );
  });
});
