import { afterEach, describe, expect, it, vi } from 'vitest';
import { q } from '../query_node.ts';
import { QueryTemplate } from '../query_template.ts';
import { canonicalExpression, type CanonicalRules } from './canonical_expression.ts';

/** Rules that reorder `plus` chains and commute `multiply`. */
const RULES: CanonicalRules = {
  spelling: (node) => node,
  commutes: (operator) => 'multiply' in operator,
  reorders: (operator) => 'add' in operator,
};

describe('canonical form of an invocation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keys as the form of the plain tree without building the bound tree', () => {
    const template = q.template(
      { left: 'expression', right: 'expression' },
      ({ left, right }, tq) =>
        tq.binary(
          tq.binary(right, { add: {} }, tq.ident('m')),
          { add: {} },
          tq.binary(left, { multiply: {} }, tq.ident('b')),
        ),
    );
    const ident = (name: string) => q.uncached.ident(name);
    const invocation = template.bind({ left: ident('z'), right: ident('a') });
    const plain = q.uncached.binary(
      q.uncached.binary(ident('a'), { add: {} }, ident('m')),
      { add: {} },
      q.uncached.binary(ident('z'), { multiply: {} }, ident('b')),
    );
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const form = canonicalExpression(invocation, RULES);
    expect({
      builtBoundTree: bound.mock.calls.length > 0,
      equal: form.structuralKey === canonicalExpression(plain, RULES).structuralKey,
    }).toEqual({ builtBoundTree: false, equal: true });
  });
});
