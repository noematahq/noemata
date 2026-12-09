import { describe, expect, test } from 'vitest';
import { compileCEL } from './compile.ts';
import { planCommonSubexpressions } from './extract_common.ts';

/**
 * Plan CSE for `expression` using the same inputs `compileCEL` feeds it.
 * These expressions have no aggregates, so `compiled.ast` matches the
 * post-aggregate `evalAst` the production path plans against.
 */
function plan(expression: string) {
  const compiled = compileCEL(expression);
  return planCommonSubexpressions(compiled.ast, compiled.identifiers);
}

describe('planCommonSubexpressions', () => {
  test('lifts a subexpression repeated across map entries to one slot', () => {
    const p = plan("{ 'a': json(foo).a, 'b': json(foo).b }");
    expect(p.slotIds.length).toBe(1); // json(foo)
    expect(p.hasSlots).toBe(true);
  });

  test('a subexpression used once is not lifted', () => {
    const p = plan('json(foo).a');
    expect(p.slotIds.length).toBe(0);
    expect(p.hasSlots).toBe(false);
  });

  test('repeated bare identifiers are trivial — not lifted', () => {
    expect(plan('foo + foo + foo').slotIds.length).toBe(0);
  });

  test('repeated literals are trivial — not lifted', () => {
    expect(plan('1 + 1 + 1').slotIds.length).toBe(0);
  });

  test('nested repeats lift both the inner and outer subexpression', () => {
    // json(foo) (×2) and json(foo).a (×2) are both non-trivial repeats.
    expect(plan('json(foo).a + json(foo).a').slotIds.length).toBe(2);
  });

  test('a repeated arithmetic subexpression is lifted', () => {
    expect(plan('(x + y) * (x + y)').slotIds.length).toBe(1);
  });

  test('distinct calls over different arguments are not merged', () => {
    expect(plan('json(foo).a + json(bar).a').slotIds.length).toBe(0);
  });

  test('an id() name cannot forge a key collision with the surrounding structure', () => {
    // Sibling keys are joined by `,`, so an unquoted name holding one
    // would let `[id("a,id:b")]` key identically to `[a, b]` — two
    // structurally different lists sharing one memoized slot.
    expect(plan('size([a, b]) + size([id("a,id:b")])').slotIds).toEqual([]);
  });

  test('slot ids avoid a user identifier of the same name', () => {
    // A column literally named __cse_0 forces the mint to salt.
    const p = plan('json(__cse_0).a + json(__cse_0).b');
    expect(p.slotIds.length).toBe(1);
    expect(p.slotIds[0]).not.toBe('__cse_0');
  });
});
