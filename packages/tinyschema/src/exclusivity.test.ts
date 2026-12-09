import { describe, expect, it } from 'vitest';
import { ts } from './tiny_schema.ts';
import { atMostOneOf, mutuallyExclusive } from './exclusivity.ts';
import { coalesceSchemaErrors } from './validation/coalesce.ts';
import { createValidatorFromSchema } from './validation/create_validator.ts';

/**
 * Driven through {@link createValidatorFromSchema} — the path production uses —
 * so these also pin that `dependentSchemas` carrying `Schema` values serializes
 * correctly rather than only type-checking.
 */
function verdicts(schema: Parameters<typeof createValidatorFromSchema>[0], cases: unknown[]) {
  const validator = createValidatorFromSchema(schema);
  return cases.map((value) => (validator.validate(value).valid ? 'accept' : 'reject'));
}

const PROPS = { a: ts.string(), b: ts.string(), c: ts.string() };

describe('mutuallyExclusive', () => {
  it('rejects the trigger key alongside any excluded key, and nothing else', () => {
    const schema = ts.object(PROPS, { ...mutuallyExclusive('a', ['b', 'c']) });
    expect(
      verdicts(schema, [
        {},
        { a: '1' },
        { b: '1' },
        { b: '1', c: '1' },
        { a: '1', b: '1' },
        { a: '1', c: '1' },
        { a: '1', b: '1', c: '1' },
      ]),
    ).toEqual(['accept', 'accept', 'accept', 'accept', 'reject', 'reject', 'reject']);
  });

  it('is one-directional — the excluded keys do not constrain each other', () => {
    const schema = ts.object(PROPS, { ...mutuallyExclusive('a', ['b']) });
    expect(verdicts(schema, [{ b: '1', c: '1' }, { c: '1' }])).toEqual(['accept', 'accept']);
  });
});

describe('atMostOneOf', () => {
  it('accepts none or exactly one of the listed keys', () => {
    const schema = ts.object(PROPS, { ...atMostOneOf(['a', 'b']) });
    expect(
      verdicts(schema, [
        {},
        { a: '1' },
        { b: '1' },
        { c: '1' },
        { a: '1', c: '1' },
        { a: '1', b: '1' },
      ]),
    ).toEqual(['accept', 'accept', 'accept', 'accept', 'accept', 'reject']);
  });

  it('rejects any pair drawn from three alternatives', () => {
    const schema = ts.object(PROPS, { ...atMostOneOf(['a', 'b', 'c']) });
    expect(
      verdicts(schema, [{ a: '1' }, { a: '1', b: '1' }, { b: '1', c: '1' }, { a: '1', c: '1' }]),
    ).toEqual(['accept', 'reject', 'reject', 'reject']);
  });
});

/**
 * An exclusion is worth stating only if the author can act on what it says.
 * Both halves are named, and the issue is anchored to a conflicting property —
 * not to the object, which would leave an author re-reading a whole block.
 */
describe('exclusion diagnostics', () => {
  const issues = (schema: Parameters<typeof createValidatorFromSchema>[0], value: unknown) =>
    coalesceSchemaErrors(createValidatorFromSchema(schema).validate(value).errors);

  it('names the pair and points at the excluded property', () => {
    expect(
      issues(ts.object(PROPS, { ...mutuallyExclusive('a', ['b', 'c']) }), { a: '1', c: '1' }),
    ).toEqual([{ pointer: '/c', message: '"c" cannot be combined with "a"' }]);
  });

  it('reports both directions for a symmetric pair, since either may go', () => {
    expect(issues(ts.object(PROPS, { ...atMostOneOf(['a', 'b']) }), { a: '1', b: '1' })).toEqual([
      { pointer: '/b', message: '"b" cannot be combined with "a"' },
      { pointer: '/a', message: '"a" cannot be combined with "b"' },
    ]);
  });
});
