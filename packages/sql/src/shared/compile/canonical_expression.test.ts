import { describe, expect, it } from 'vitest';
import { q } from '../query_node.ts';
import type { QueryExpressionNode } from '../query_node.ts';
import type { CanonicalRules } from './canonical_expression.ts';
import { canonicalExpression, NO_REORDERING } from './canonical_expression.ts';

const [a, b, c] = [q.uncached.ident('a'), q.uncached.ident('b'), q.uncached.ident('c')];
const and = { and: {} };
const equal = { equal: {} };

/** Rules for the traversal: `=` commutes, `AND` reorders, and `same(x)` is a spelling of `x`. */
const rules: CanonicalRules = {
  spelling: (node) =>
    node.kind === 'function_call' && node.body.name === 'same' ? node.body.arguments[0]! : node,
  commutes: (operator) => 'equal' in operator,
  reorders: (operator) => 'and' in operator,
};

describe('canonicalExpression', () => {
  it('does not normalize parameter payloads as expressions', () => {
    const payload = [
      { template: 'welcome' },
      q.uncached.native(a, 'generic'),
      q.uncached.call('same', [a]),
    ];
    const node = q.uncached.param('p', payload, 'json');
    expect(canonicalExpression(node, rules)).toBe(node);
  });

  it('removes native wrappers and reorders nothing under NO_REORDERING', () => {
    const native = q.uncached.native(q.uncached.binary(b, equal, a), 'generic');
    expect(canonicalExpression(q.uncached.binary(native, and, a), NO_REORDERING)).toEqual(
      q.uncached.binary(q.uncached.binary(b, equal, a), and, a),
    );
  });

  it('orders the operands the rules allow, through native wrappers and respelled nodes', () => {
    const chain = (...operands: QueryExpressionNode[]) =>
      operands.reduce((left, right) => q.uncached.binary(left, and, right));
    expect({
      commuted: canonicalExpression(q.uncached.binary(b, equal, a), rules),
      kept: canonicalExpression(q.uncached.binary(b, { less_than: {} }, a), rules),
      flattened: canonicalExpression(
        q.uncached.binary(c, and, q.uncached.native(q.uncached.binary(b, and, a), 'generic')),
        rules,
      ),
      respelled: canonicalExpression(
        q.uncached.call('same', [q.uncached.binary(b, equal, a)]),
        rules,
      ),
    }).toEqual({
      commuted: q.uncached.binary(a, equal, b),
      kept: q.uncached.binary(b, { less_than: {} }, a),
      flattened: chain(a, b, c),
      respelled: q.uncached.binary(a, equal, b),
    });
  });

  it('returns a chain whose operands are in their order as it is', () => {
    const ordered = q.uncached.binary(q.uncached.binary(a, and, b), and, c);
    const nested = q.uncached.binary(a, and, q.uncached.binary(b, and, c));
    expect({
      ordered: canonicalExpression(ordered, rules) === ordered,
      nested: canonicalExpression(nested, rules),
    }).toEqual({ ordered: true, nested: ordered });
  });
});
