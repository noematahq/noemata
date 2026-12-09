import { describe, expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import {
  contextQueryInputSchema,
  exprQuerySchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';

/**
 * The join keys are hoisted onto the structured query but kept mutually
 * exclusive by the schema (an exclusive `oneOf` over "no join" plus one branch
 * per kind). These assert that exclusivity end-to-end.
 */
describe('structured-query join schema — exclusivity', () => {
  // The realistic `@expr/query` path: validated against the bundled document so
  // the structured-query `$ref` resolves and the exclusive `oneOf` applies.
  const exprValidator = blocksDocument.toValidator({ root: exprQuerySchema });
  const exprValid = (body: unknown): boolean =>
    exprValidator.validate({ '@expr/query': body }).valid;

  test.each([
    ['a join-less query', { from: 'a' }],
    [
      'a single left_join with `as`',
      { from: 'a', as: 't', left_join: { from: 'b', on: 't.id = b.id' } },
    ],
    ['a cross_join (no condition)', { from: 'a', cross_join: { from: 'b' } }],
    ['USING with a column list', { from: 'a', inner_join: { from: 'b', using: ['id', 'region'] } }],
    [
      'a nested-query join target',
      { from: 'a', left_join: { from: { '@expr/query': 'SELECT 1' }, on: 'x' } },
    ],
  ])('@expr/query accepts %s', (_label, body) => {
    expect(exprValid(body)).toBe(true);
  });

  test('@expr/query rejects two join keys', () => {
    expect(
      exprValid({
        from: 'a',
        left_join: { from: 'b', on: 'x' },
        right_join: { from: 'c', on: 'y' },
      }),
    ).toBe(false);
  });

  // The closed query-body schema (used by `@expr/query`, `@expr/range_query`
  // and `@expr/timeseries_query`) combines the structured body with its
  // `resolution` / `transform` options under `unevaluatedProperties: false`, so
  // it additionally rejects unknown keys while still allowing the options.
  const closedValidator = createValidatorFromSchema(contextQueryInputSchema);
  const closedValid = (value: unknown): boolean => closedValidator.validate(value).valid;

  test('the closed schema allows a join alongside the resolution option', () => {
    expect(closedValid({ from: 'a', left_join: { from: 'b', on: 'x' }, resolution: 'high' })).toBe(
      true,
    );
  });

  test.each([
    [
      'two join keys',
      { from: 'a', left_join: { from: 'b', on: 'x' }, right_join: { from: 'c', on: 'y' } },
    ],
    // A valid join plus a malformed second key is still rejected offline (the
    // base validates every present join key's value, and "at most one" forbids
    // the co-occurrence) — not deferred to the runtime guard.
    [
      'a valid join + an empty-object sibling key',
      { from: 'a', left_join: { from: 'b', on: 'x' }, inner_join: {} },
    ],
    [
      'a valid join + a non-object sibling key',
      { from: 'a', left_join: { from: 'b', on: 'x' }, inner_join: 123 },
    ],
    ['a single malformed join key', { from: 'a', inner_join: {} }],
    // `as` aliases the driving relation for a join — meaningless without one,
    // and now rejected by the schema rather than only the runtime guard.
    ['a top-level `as` with no join', { from: 'a', as: 't' }],
    ['an unknown top-level key', { from: 'a', bogus: 1 }],
    [
      'an unknown key inside a join target',
      { from: 'a', left_join: { from: 'b', on: 'x', bogus: 1 } },
    ],
    ['a join target without `from`', { from: 'a', left_join: { on: 'x' } }],
  ])('the closed schema rejects %s', (_label, value) => {
    expect(closedValid(value)).toBe(false);
  });
});
