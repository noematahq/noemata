import { describe, expect, test } from 'vitest';
import type { CollectedExpression } from './walk_embedded_expressions.ts';
import { collectEmbeddedExpressions } from './walk_embedded_expressions.ts';
import { ResolveDepthExceededError } from './resolve_errors.ts';

/** Walk `value`, returning the collected expressions and the reconstructor. */
function walk(value: unknown) {
  const expressions: CollectedExpression[] = [];
  const reconstruct = collectEmbeddedExpressions(value, '', expressions);
  return { expressions, reconstruct };
}

describe('collectEmbeddedExpressions', () => {
  test('returns a primitive verbatim with no expressions', () => {
    const { expressions, reconstruct } = walk('hello');
    expect(expressions).toEqual([]);
    expect(reconstruct([])).toBe('hello');
  });

  test('rebuilds a static object/array with no expressions', () => {
    const value = { a: 'one', b: ['two', 3] };
    const { expressions, reconstruct } = walk(value);
    expect(expressions).toEqual([]);
    expect(reconstruct([])).toEqual(value);
  });

  test('collects a top-level expression and substitutes the resolved value', () => {
    const expr = { '@expr/get_context': 'val' };
    const { expressions, reconstruct } = walk(expr);
    expect(expressions).toEqual([{ path: '', expression: expr }]);
    expect(reconstruct(['resolved'])).toBe('resolved');
  });

  test('collects nested expressions in walk order and rebuilds the shape', () => {
    const a = { '@expr/get_context': 'a' };
    const b = { '@expr/get_context': 'b' };
    const { expressions, reconstruct } = walk({ x: a, items: ['static', b] });
    expect(expressions.map((e) => e.expression)).toEqual([a, b]);
    expect(expressions.map((e) => e.path)).toEqual(['.x', '.items[1]']);
    expect(reconstruct(['A', 'B'])).toEqual({ x: 'A', items: ['static', 'B'] });
  });

  test('does not descend into an expression’s input subtree', () => {
    // The inner `@expr/get_context` is data inside the literal's input,
    // not an expression to collect.
    const literal = { '@expr/literal': { '@expr/get_context': 'x' } };
    const { expressions, reconstruct } = walk({ wrapped: literal });
    expect(expressions).toEqual([{ path: '.wrapped', expression: literal }]);
    expect(reconstruct(['kept'])).toEqual({ wrapped: 'kept' });
  });

  test('throws ResolveDepthExceededError on excessive nesting', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < 100; i++) {
      deep = { next: deep };
    }
    expect(() => walk(deep)).toThrow(ResolveDepthExceededError);
  });
});
