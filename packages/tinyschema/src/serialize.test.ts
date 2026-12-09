import { describe, expect, test } from 'vitest';
import { ts } from './tiny_schema.ts';
import type { Schema } from './schema.ts';
import type { JSONSchemaDocument } from './json_schema.ts';
import { UnresolvedSchemaError } from './unresolved_schema_error.ts';
import { createValidatorFromSchema } from './validation/create_validator.ts';

test('preserves exactly-one matching within nested oneOf groups', () => {
  const schema = ts.oneOf([
    ts.string({ pattern: '^a' }),
    ts.oneOf([ts.string({ minLength: 2 }), ts.string({ maxLength: 4 })]),
  ]);
  const validator = createValidatorFromSchema(schema);
  const values = ['', 'a', 'abc', 'abcde', 'z', 'zz', 'zzzzz', null];
  expect(values.map((value) => ({ value, valid: validator.validate(value).valid }))).toEqual([
    { value: '', valid: true },
    { value: 'a', valid: false },
    { value: 'abc', valid: true },
    { value: 'abcde', valid: false },
    { value: 'z', valid: true },
    { value: 'zz', valid: false },
    { value: 'zzzzz', valid: true },
    { value: null, valid: false },
  ]);
});

describe('required-first autocomplete ordering', () => {
  test('ranks required properties ahead of optional ones via suggestSortText', () => {
    const schema = ts.object(
      { from: ts.string(), y: ts.string(), color: ts.string() },
      { required: ['from', 'y'] },
    );

    const doc = ts.standalone(schema, { $id: 'Test' });

    // Required properties get a `0_<key>` rank (alphabetical within the tier).
    expect(doc).toMatchObject({
      properties: {
        from: { suggestSortText: '0_from' },
        y: { suggestSortText: '0_y' },
      },
    });
    // Optional properties are left alone (alphabetical fallback in the editor).
    expect(JSON.stringify(doc)).not.toContain('0_color');
  });

  test('annotates required properties referenced via $ref through an allOf', () => {
    const inner = ts.def('Inner', ts.string());
    const schema = ts.object({ from: inner, color: inner }, { required: ['from'] });

    const doc = ts.standalone(schema, { $id: 'Test' });

    // The hint sits on the property occurrence (sibling of `$ref`), not the def.
    expect(doc).toMatchObject({
      properties: { from: { $ref: '#/$defs/Inner', suggestSortText: '0_from' } },
    });
  });

  test('keeps the rank when a required property’s type comes from a slot', () => {
    const generic = ts.generic('Entry', { Value: ts.any() }, (slots) =>
      ts.robject({ key: ts.string(), value: slots.Value }, { additionalProperties: false }),
    );

    const doc = ts.standalone(generic({ Value: ts.number() }), {
      $id: 'Test',
      draft: 'draft/2019-09',
    });

    expect(doc.$defs.Entry).toMatchObject({
      properties: {
        key: { type: 'string', suggestSortText: '0_key' },
        value: { type: 'number', suggestSortText: '0_value' },
      },
    });
  });
});

describe('unresolved schema slots', () => {
  test('throws a path-annotated error when a property slot is undefined', () => {
    // Mimics a circular-import capture: the referenced schema was `undefined`
    // when this object was constructed.
    const schema = ts.object({ from: ts.string(), broken: undefined as unknown as Schema });

    expect(() => ts.standalone(schema, { $id: 'Test' })).toThrow(UnresolvedSchemaError);
    expect(() => ts.standalone(schema, { $id: 'Test' })).toThrow(/properties\.broken/);
  });

  test('a lazy that throws once is not permanently poisoned', () => {
    // The factory fails on its first call (as it would if a sibling schema
    // hadn't finished initializing) and succeeds afterwards. The lazy must
    // re-run the factory rather than latch the failure.
    let calls = 0;
    const lazy = ts.lazy(() => {
      calls += 1;
      if (calls === 1) {
        throw new Error('not ready');
      }
      return ts.string();
    });
    const schema = ts.object({ value: lazy });

    expect(() => ts.standalone(schema, { $id: 'Test' })).toThrow('not ready');
    // Second attempt succeeds — a stale `resolving` flag would instead report
    // the misleading "Circular dependency detected" here.
    expect(ts.standalone(schema, { $id: 'Test' })).toMatchObject({
      properties: { value: { type: 'string' } },
    });
  });
});

describe('dropEmptyProperties', () => {
  const serialized = (schema: Schema): JSONSchemaDocument => ts.standalone(schema, { $id: 'T' });

  test('omits an empty properties map from a record-style object', () => {
    const doc = serialized(ts.object({}, { additionalProperties: ts.string() }));
    expect(doc).toMatchObject({ type: 'object', additionalProperties: { type: 'string' } });
    expect(doc).not.toHaveProperty('properties');
  });

  test('keeps properties when required names an entry', () => {
    const doc = serialized(ts.object({ a: ts.string() }, { required: ['a'] }));
    expect(doc).toHaveProperty('properties');
  });

  test('keeps an empty properties map on an untyped node, which marks it an object', () => {
    // `resolveToObject` recognises an untyped node as an object *because*
    // `properties` is present; dropping it there would silently skip the
    // unsatisfiable-allOf check.
    const doc = serialized(ts.defaults({ properties: {}, additionalProperties: false }, ts.any()));
    expect(doc).toHaveProperty('properties');
  });
});
