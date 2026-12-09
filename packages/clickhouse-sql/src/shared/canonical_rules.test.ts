import { describe, expect, it, vi } from 'vitest';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { canonicalExpression } from '@noemata/sql/compile/canonical_expression.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import type { QueryBinaryOperator, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_CANONICAL_RULES } from './canonical_rules.ts';

const key = (node: QueryExpressionNode) =>
  structuralKey(canonicalExpression(node, CLICKHOUSE_CANONICAL_RULES));

const OPERATORS: readonly QueryBinaryOperator[] = [
  { add: {} },
  { subtract: {} },
  { multiply: {} },
  { divide: {} },
  { concatenate: {} },
  { equal: {} },
  { not_equal: {} },
  { less_than: {} },
  { less_than_or_equal: {} },
  { greater_than: {} },
  { greater_than_or_equal: {} },
  { is_distinct_from: {} },
  { is_not_distinct_from: {} },
  { and: {} },
  { or: {} },
];

/** Returns whether swapping the operands preserves the key for each binary operator. */
function swaps(left: QueryExpressionNode, right: QueryExpressionNode): Record<string, boolean> {
  return Object.fromEntries(
    OPERATORS.map((operator) => [
      Object.keys(operator)[0]!,
      key(q.uncached.binary(left, operator, right)) ===
        key(q.uncached.binary(right, operator, left)),
    ]),
  );
}

describe('CLICKHOUSE_CANONICAL_RULES', () => {
  it('normalizes commutative operators and addition with a number literal', () => {
    const swapped = {
      add: false,
      subtract: false,
      multiply: true,
      divide: false,
      concatenate: false,
      equal: true,
      not_equal: true,
      less_than: false,
      less_than_or_equal: false,
      greater_than: false,
      greater_than_or_equal: false,
      is_distinct_from: false,
      is_not_distinct_from: false,
      and: true,
      or: true,
    };
    expect({
      columns: swaps(q.uncached.ident('a'), q.uncached.ident('b')),
      number: swaps(q.uncached.ident('a'), q.uncached.number(1)),
      string: swaps(q.uncached.ident('a'), q.uncached.string('1')),
      intervals: swaps(q.uncached.interval(1, 'day'), q.uncached.interval(1, 'month')),
    }).toEqual({
      columns: swapped,
      number: { ...swapped, add: true },
      string: swapped,
      intervals: swapped,
    });
  });

  it('flattens and orders AND and OR chains', () => {
    const [a, b, c] = [q.uncached.ident('a'), q.uncached.ident('b'), q.uncached.ident('c')];
    const and = { and: {} };
    const or = { or: {} };
    expect({
      regrouped: key(q.uncached.binary(a, and, q.uncached.binary(b, and, c))),
      reordered: key(q.uncached.binary(q.uncached.binary(c, and, a), and, b)),
      mixed: key(q.uncached.binary(a, and, q.uncached.binary(b, or, c))),
    }).toEqual({
      regrouped: key(q.uncached.binary(q.uncached.binary(a, and, b), and, c)),
      reordered: key(q.uncached.binary(q.uncached.binary(a, and, b), and, c)),
      mixed: key(q.uncached.binary(q.uncached.binary(c, or, b), and, a)),
    });
    expect(key(q.uncached.binary(a, and, q.uncached.binary(b, or, c)))).not.toBe(
      key(q.uncached.binary(q.uncached.binary(a, and, b), or, c)),
    );
  });

  it('keeps the order of IN lists', () => {
    const list = (...values: number[]) =>
      q.uncached.in(q.uncached.ident('v'), {
        values: { expressions: values.map((value) => q.uncached.number(value)) },
      });
    expect(key(list(1, 2))).not.toBe(key(list(2, 1)));
    expect(key(list(1, 2))).toBe(key(list(1, 2)));
  });
});

describe('ClickHouse spellings of an invocation', () => {
  const inner = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
  const template = q.template(
    { args: { list: 'expression' }, value: 'expression', fallback: { optional: 'expression' } },
    ({ args, value, fallback }, tq) =>
      tq.call('coalesce', [
        inner.nest({ value }),
        args,
        tq.case({ branches: [{ when: value, then: value }], else: fallback }),
      ]),
  );

  it('reads a coalesce call through list, optional and nested slots without building the bound tree', () => {
    const invocations = [undefined, q.uncached.number(0)].map((fallback) =>
      template.bind({
        args: [q.uncached.ident('a'), q.uncached.ident('b')],
        value: q.uncached.ident('x'),
        fallback,
      }),
    );
    const expanded = invocations.map((invocation) =>
      structuralKey(CLICKHOUSE_CANONICAL_RULES.spelling(expandInvocations(invocation))),
    );
    const literal = q
      .template({ value: 'expression' }, ({ value }) => value)
      .bind({
        value: q.uncached.number(2),
      });
    const builds = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const spellings = invocations.map((invocation) => {
      const spelling = CLICKHOUSE_CANONICAL_RULES.spelling(invocation);
      return { kind: spelling.kind, key: structuralKey(spelling) };
    });
    const commutes = CLICKHOUSE_CANONICAL_RULES.commutes(
      { add: {} },
      literal,
      q.uncached.ident('y'),
    );
    expect({ spellings, commutes, builds: builds.mock.calls.length }).toEqual({
      spellings: expanded.map((key) => ({ kind: 'coalesce', key })),
      commutes: true,
      builds: 0,
    });
    builds.mockRestore();
  });
});
