import { describe, expect, it } from 'vitest';
import { ts } from '../tiny_schema.ts';
import { forbiddenPropertyNames } from '../exclusivity.ts';
import { createValidatorFromSchema } from './create_validator.ts';
import { coalesceSchemaErrors } from './coalesce.ts';

/** Tests {@link coalesceSchemaErrors} against errors from the cfworker validator. */

function coalesce(schema: Parameters<typeof createValidatorFromSchema>[0], value: unknown) {
  const result = createValidatorFromSchema(schema).validate(value);
  return coalesceSchemaErrors(result.errors);
}

describe('coalesceSchemaErrors', () => {
  it('returns an empty list when the instance is valid', () => {
    const schema = ts.object({ a: ts.string() }, { required: ['a'] });
    expect(coalesce(schema, { a: 'ok' })).toEqual([]);
  });

  it('drops wrapper messages and keeps the concrete failure', () => {
    // Keep the rewritten rejection and omit the wrapper message.
    const schema = ts.object({ a: ts.string() }, { additionalProperties: false });
    expect(coalesce(schema, { a: 'ok', b: 1 })).toEqual([
      { pointer: '', message: 'Unexpected property "b"' },
    ]);
  });

  it('reports a forbidden property name as not allowed', () => {
    const schema = ts.object(
      {},
      {
        additionalProperties: ts.number(),
        propertyNames: forbiddenPropertyNames(['readonly'], 'Use the connection setting.'),
      },
    );
    expect(coalesce(schema, { max_threads: 2, readonly: 0 })).toEqual([
      { pointer: '', message: 'Property "readonly" is not allowed here' },
    ]);
  });

  it('picks the deepest branch of a oneOf with one clear winner', () => {
    // The string branch fails at the root with a type miss. The object
    // branch fails one level deeper, on `field`. Only the object branch's
    // diagnostic should survive.
    const schema = ts.oneOf([
      ts.string(),
      ts.object({ field: ts.string() }, { required: ['field'] }),
    ]);
    expect(coalesce(schema, { field: 42 })).toEqual([
      { pointer: '/field', message: 'Instance type "number" is invalid. Expected "string".' },
    ]);
  });

  it('synthesizes "Unknown variant" for tagged-union discriminator misses', () => {
    // Each single-keyed branch fails its required discriminator.
    const schema = ts.oneOf([
      ts.object({ '@kind/a': ts.string() }, { required: ['@kind/a'] }),
      ts.object({ '@kind/b': ts.string() }, { required: ['@kind/b'] }),
      ts.object({ '@kind/c': ts.string() }, { required: ['@kind/c'] }),
    ]);
    expect(coalesce(schema, { '@kind/d': 'x' })).toEqual([
      { pointer: '', message: 'Unknown variant; expected one of: @kind/a, @kind/b, @kind/c' },
    ]);
  });

  it('merges shape misses into a single "No matching shape" message', () => {
    // The empty object fails the string branch and both required-key checks.
    const schema = ts.oneOf([
      ts.string(),
      ts.object({ from: ts.string() }, { required: ['from'] }),
      ts.object({ sql: ts.string() }, { required: ['sql'] }),
    ]);
    expect(coalesce(schema, {})).toEqual([
      {
        pointer: '',
        message:
          'No matching shape; expected a string or an object with "from" or an object with "sql".',
      },
    ]);
  });

  it('folds a nested "No matching shape" summary into the enclosing merge', () => {
    // The structured branch has its own `oneOf`; its summary must join the
    // outer string and `sql` alternatives with the nested `from` alternatives.
    const schema = ts.oneOf([
      ts.string(),
      ts.object({ sql: ts.string() }, { required: ['sql'] }),
      ts.oneOf([
        ts.object({ from: ts.string() }, { required: ['from'] }),
        ts.object({ union_all: ts.array(ts.string()) }, { required: ['union_all'] }),
      ]),
    ]);
    expect(coalesce(schema, {})).toEqual([
      {
        pointer: '',
        message:
          'No matching shape; expected a string or an object with "from" or an object with "sql" or an object with "union_all".',
      },
    ]);
  });

  /**
   * Closed `allOf` branches can report valid sibling properties as unexpected
   * when another subschema misses a required key. These tests cover coalescing
   * those messages with the branch's primary error.
   */
  describe('closed branches (unevaluatedProperties: false)', () => {
    const options = ts.object({ resolution: ts.string(['low', 'high']) });
    const closed = ts.oneOf([
      ts.string(),
      ts.allOf([ts.object({ sql: ts.string() }, { required: ['sql'] }), options], {
        unevaluatedProperties: false,
      }),
      ts.allOf(
        [ts.object({ from: ts.string(), select: ts.object({}) }, { required: ['from'] }), options],
        { unevaluatedProperties: false },
      ),
    ]);

    it('merges shape misses even when a stray key masks each branch', () => {
      // The structured branch misses `from`; the other branches also reject the value.
      expect(coalesce(closed, { select: { as: { x: 'count()' } } })).toEqual([
        {
          pointer: '',
          message:
            'No matching shape; expected a string or an object with "from" or an object with "sql".',
        },
      ]);
    });

    it('reports only the stray key when one branch established its shape', () => {
      // The structured branch matches; the other branches do not apply.
      expect(coalesce(closed, { from: 'spans', resolutoin: 'high' })).toEqual([
        { pointer: '', message: 'Unexpected property "resolutoin"' },
      ]);
    });

    it('keeps a genuine stray key alongside a real error in the same branch', () => {
      // Preserve the enum error and both unexpected-property errors.
      expect(coalesce(closed, { from: 'spans', resolution: 'nope', bogus: 1 })).toEqual([
        { pointer: '/resolution', message: 'Instance does not match any of ["low","high"].' },
        { pointer: '', message: 'Unexpected property "resolution"' },
        { pointer: '', message: 'Unexpected property "bogus"' },
      ]);
    });
  });

  it('prefers the branches own issues when they all expected the same key', () => {
    // Both branches have the same required-key error. Preserve that detail.
    const shape = ts.object({ a: ts.string() }, { required: ['a'], additionalProperties: false });
    const schema = ts.oneOf([shape, shape]);
    expect(coalesce(schema, { b: 1 })).toEqual([
      { pointer: '', message: 'Instance does not have required property "a".' },
      { pointer: '', message: 'Unexpected property "b"' },
    ]);
  });

  it('drops shallow pointers when a deeper pointer covers the same subtree', () => {
    // Keep the nested rejection and omit the parent wrapper error.
    const schema = ts.object(
      {
        nested: ts.object({ a: ts.string() }, { additionalProperties: false }),
      },
      { required: ['nested'] },
    );
    const issues = coalesce(schema, { nested: { a: 'ok', b: 1 } });
    expect(issues).toEqual([{ pointer: '/nested', message: 'Unexpected property "b"' }]);
  });

  it('rewrites unevaluatedProperties rejections (not just additionalProperties)', () => {
    // `unevaluatedProperties` errors use the same message as `additionalProperties` errors.
    const schema = ts.allOf([ts.object({ a: ts.string() }, { required: ['a'] })], {
      unevaluatedProperties: false,
    });
    expect(coalesce(schema, { a: 'ok', b: 1 })).toEqual([
      { pointer: '', message: 'Unexpected property "b"' },
    ]);
  });

  it('keeps the dependentRequired leaf message (not dropped as a wrapper)', () => {
    // Keep the leaf diagnostic for a `dependentRequired` violation.
    const schema = ts.object(
      { start: ts.number(), end: ts.number() },
      { additionalProperties: false, dependentRequired: { start: ['end'], end: ['start'] } },
    );
    expect(coalesce(schema, { start: 1 })).toEqual([
      { pointer: '', message: 'Instance has "start" but does not have "end".' },
    ]);
  });

  it('rewrites maxProperties to correct wording (cfworker bug workaround)', () => {
    // cfworker uses the minProperties wording for maxProperties errors.
    const schema = ts.object({}, { maxProperties: 1 });
    expect(coalesce(schema, { a: 1, b: 2 })).toEqual([
      { pointer: '', message: 'Instance has more than 1 properties.' },
    ]);
  });

  it('preserves multiple distinct issues at the same level', () => {
    // Preserve both the missing property and unexpected property errors.
    const schema = ts.object({ a: ts.string() }, { required: ['a'], additionalProperties: false });
    const issues = coalesce(schema, { b: 1 });
    expect(issues).toEqual([
      { pointer: '', message: 'Instance does not have required property "a".' },
      { pointer: '', message: 'Unexpected property "b"' },
    ]);
  });

  it('enforces string length constraints', () => {
    // The validator reports a concrete error for an empty string.
    const schema = ts.object({ key: ts.string({ minLength: 1 }) });
    expect(coalesce(schema, { key: 'Sid' })).toEqual([]);
    expect(coalesce(schema, { key: '' })).toEqual([
      { pointer: '/key', message: 'String is too short (0 < 1).' },
    ]);
  });
});
