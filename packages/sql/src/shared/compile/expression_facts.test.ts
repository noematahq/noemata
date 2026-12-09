import { describe, expect, test } from 'vitest';
import { q } from '../query_node.ts';
import type { QueryExpressionNode, QueryNode } from '../query_node.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { expressionFacts, factsAndNames } from './expression_facts.ts';
import { levelNames } from './references.ts';
import { structuralDialect } from './test_dialect.ts';

const facts = (node: QueryNode) => {
  const { facts: rest, names: references } = factsAndNames(node, structuralDialect.context);
  return {
    ...expandInvocations(rest),
    references: references === undefined ? undefined : [...references].sort(),
  };
};

const equals = (column: string) =>
  q.uncached.binary(q.uncached.ident(column), { equal: {} }, q.uncached.number(1));
const count = (filter?: QueryExpressionNode) =>
  q.uncached.aggregate('count', { star: {} }, filter === undefined ? undefined : { filter });

describe('expressionFacts', () => {
  test('records an aggregate call with its filter, and the names the level references', () => {
    expect(
      facts(q.uncached.binary(count(equals('a')), { add: {} }, q.uncached.ident(['t', 'b']))),
    ).toEqual({
      aggregate: true,
      window: false,
      filters: [equals('a')],
      references: ['a', 'b', 't.b'],
    });
  });

  test('an aggregate with no filter leaves the filters unset', () => {
    expect(facts(q.uncached.binary(count(), { add: {} }, count(equals('a'))))).toEqual({
      aggregate: true,
      window: false,
      filters: undefined,
      references: ['a'],
    });
  });

  test('an aggregate under a window is a window, and forfeits its filter', () => {
    expect(
      facts(
        q.uncached.over(
          count(equals('a')),
          q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
        ),
      ),
    ).toEqual({
      aggregate: false,
      window: true,
      filters: undefined,
      references: ['a'],
    });
  });

  test('a nested query is its own scope', () => {
    const subquery = q.uncached.select({
      items: [q.uncached.selectItem(count())],
      from: q.uncached.ident('s'),
    });
    expect(
      facts(
        q.uncached.binary(
          q.uncached.scalarSubquery(subquery),
          { add: {} },
          q.uncached.ident('outer'),
        ),
      ),
    ).toEqual({
      aggregate: false,
      window: false,
      filters: [],
      references: ['outer'],
    });
    expect(facts(q.uncached.in(q.uncached.ident('x'), { subquery }))).toEqual({
      aggregate: false,
      window: false,
      filters: [],
      references: ['x'],
    });
  });

  test('walks the own level of a select root, but not a derived table under it', () => {
    const select = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(count(equals('a'))),
          q.uncached.unqualifiedIdentifier('n'),
        ),
      ],
      from: q.uncached.select({
        items: [q.uncached.selectItem(count())],
        from: q.uncached.ident('t'),
      }),
      having: q.uncached.binary(q.uncached.ident('n'), { greater_than: {} }, q.uncached.number(0)),
    });
    expect(facts(select)).toEqual({
      aggregate: true,
      window: false,
      filters: [equals('a')],
      references: ['a', 'n'],
    });
  });

  test('text the dialect cannot read counts as an aggregate reading every row, with unknown references', () => {
    expect(facts(q.uncached.syntax.expression('count()'))).toEqual({
      aggregate: true,
      window: false,
      filters: undefined,
      references: undefined,
    });
  });
});

test('reads facts without changing serialized syntax', () => {
  const node = q.uncached.binary(q.uncached.ident('x'), { add: {} }, q.uncached.number(1));
  const before = JSON.stringify(node);
  expect([...levelNames(node, structuralDialect.context)!]).toEqual(['x']);
  expect(JSON.stringify(node)).toBe(before);
  const changed = q.uncached.binary(q.uncached.ident('y'), { add: {} }, q.uncached.number(1));
  expect([...levelNames(changed, structuralDialect.context)!]).toEqual(['y']);
});

describe('a node that holds a template invocation', () => {
  const windowed = (column: QueryExpressionNode) =>
    q.uncached.over(
      q.uncached.aggregate('sum', { expressions: [column] }),
      q.uncached.windowSpecification({ partition_by: [column] }),
    );
  const filtered = q.template({ x: 'expression' }, ({ x }, tq) =>
    tq.aggregate('count', { star: {} }, { filter: tq.binary(x, { equal: {} }, tq.number(1)) }),
  );
  const partitioned = q.template({ x: 'expression' }, ({ x }, tq) =>
    tq.over(
      tq.aggregate('sum', { expressions: [x] }),
      tq.windowSpecification({ partition_by: [x] }),
    ),
  );
  /** `a op b op c`, with `b` built by the template. */
  const around = (a: QueryExpressionNode, b: QueryExpressionNode, c: QueryExpressionNode) =>
    q.uncached.binary(q.uncached.binary(a, { add: {} }, b), { add: {} }, c);

  test('reads the facts of each invocation in walk order', () => {
    const node = around(
      count(equals('a')),
      filtered.bind({ x: q.uncached.ident('b') }),
      count(equals('c')),
    );
    expect(facts(node)).toEqual({
      aggregate: true,
      window: false,
      filters: [equals('a'), equals('b'), equals('c')],
      references: ['a', 'b', 'c'],
    });
  });

  test('reads the window partitions of each invocation in walk order', () => {
    const node = around(
      windowed(q.uncached.ident('a')),
      partitioned.bind({ x: q.uncached.ident('b') }),
      windowed(q.uncached.ident('c')),
    );
    expect(expressionFacts(node, structuralDialect.context).windowPartitions).toEqual([
      [q.uncached.ident('a')],
      [q.uncached.ident('b')],
      [q.uncached.ident('c')],
    ]);
  });

  test('reads the facts of a node whose invocations sit only in a nested query', () => {
    const select = q.uncached.select({
      items: [q.uncached.selectItem(count(equals('a')))],
      from: q.uncached.ident('t'),
      where: q.uncached.in(q.uncached.ident('x'), {
        subquery: q.uncached.select({
          items: [q.uncached.selectItem(filtered.bind({ x: q.uncached.ident('b') }))],
          from: q.uncached.ident('s'),
        }),
      }),
    });
    expect(expressionFacts(select, structuralDialect.context).filters).toEqual([equals('a')]);
  });
});
