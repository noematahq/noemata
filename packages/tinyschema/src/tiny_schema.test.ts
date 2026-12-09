import { expect, test, describe } from 'vitest';
import { ts } from './tiny_schema.ts';
import {
  createValidatorFromJSONSchema,
  createValidatorFromSchema,
} from './validation/create_validator.ts';

test('ts.ifThenElse routes validation by the if-schema', () => {
  const schema = ts.ifThenElse(
    ts.robject({ kind: ts.string('a') }),
    ts.robject({ kind: ts.string('a'), payload: ts.number() }),
    ts.robject({ payload: ts.string() }),
  );

  const doc = ts.standalone(schema, { $id: 'IfThenElse' });
  const validator = createValidatorFromJSONSchema(doc);

  expect(validator.validate({ kind: 'a', payload: 1 }).valid).toBe(true);
  expect(validator.validate({ kind: 'a', payload: 'wrong' }).valid).toBe(false);
  expect(validator.validate({ payload: 'ok' }).valid).toBe(true);
  expect(validator.validate({ payload: 2 }).valid).toBe(false);
});

describe('unsatisfiable schema detection', () => {
  // The TypeScript overloads for `ts.object` already constrain `required` to
  // `keyof properties`, so these mistakes can't happen in well-typed code.
  // The runtime check below is a safety net for cases that bypass typing —
  // schemas built dynamically, or passed through `as unknown as ...` casts.
  // We use `as any` here to simulate that.
  test('rejects a required key not declared in properties when additionalProperties is false', () => {
    expect(() =>
      ts.object({ foo: ts.string() }, {
        required: ['foo', 'bar'],
        additionalProperties: false,
      } as any),
    ).toThrow(/required key.*"bar".*not declared/);
  });

  test('rejects multiple missing required keys with a single error', () => {
    expect(() =>
      ts.object({ foo: ts.string() }, {
        required: ['bar', 'baz'],
        additionalProperties: false,
      } as any),
    ).toThrow(/required keys.*"bar".*"baz".*not declared/);
  });

  test('allows required keys that are declared in properties', () => {
    expect(() =>
      ts.object(
        { foo: ts.string(), bar: ts.string() },
        { required: ['foo', 'bar'], additionalProperties: false },
      ),
    ).not.toThrow();
  });

  test('allows a required key absent from properties when additionalProperties is open', () => {
    expect(() =>
      ts.object({ foo: ts.string() }, { required: ['foo', 'extra'] } as any),
    ).not.toThrow();
  });

  test('robject does not trip the check because required is derived from properties', () => {
    expect(() => ts.robject({ foo: ts.string() }, { additionalProperties: false })).not.toThrow();
  });

  test('rejects a dependentRequired dependent not declared in properties when closed', () => {
    expect(() =>
      ts.object(
        { start: ts.number() },
        { additionalProperties: false, dependentRequired: { start: ['end'] } },
      ),
    ).toThrow(/dependentRequired\["start"\].*"end".*not declared/);
  });

  test('allows a dependentRequired dependent absent from properties when open', () => {
    expect(() =>
      ts.object({ start: ts.number() }, { dependentRequired: { start: ['end'] } }),
    ).not.toThrow();
  });

  test('allows dependentRequired whose dependents are all declared', () => {
    expect(() =>
      ts.object(
        { start: ts.number(), end: ts.number() },
        { additionalProperties: false, dependentRequired: { start: ['end'], end: ['start'] } },
      ),
    ).not.toThrow();
  });

  test('ts.allOf: closed branch with sibling whose required key is unknown to it', () => {
    expect(() =>
      ts.allOf([
        ts.robject({ a: ts.string() }),
        ts.object({ c: ts.string() }, { additionalProperties: false }),
      ]),
    ).toThrow(/ts\.allOf.*"a".*closed branch's properties/);
  });

  test('ts.allOf: both branches closed, required keys disjoint', () => {
    expect(() =>
      ts.allOf([
        ts.object({ a: ts.string() }, { required: ['a'], additionalProperties: false }),
        ts.object({ b: ts.string() }, { required: ['b'], additionalProperties: false }),
      ]),
    ).toThrow(/ts\.allOf.*closed branch's properties/);
  });

  test('ts.allOf: closed branch whose properties cover sibling requireds is satisfiable', () => {
    expect(() =>
      ts.allOf([
        ts.robject({ a: ts.string() }),
        ts.object(
          { a: ts.string(), b: ts.string() },
          { required: ['b'], additionalProperties: false },
        ),
      ]),
    ).not.toThrow();
  });

  test('ts.allOf: open + open is always satisfiable', () => {
    expect(() =>
      ts.allOf([ts.robject({ a: ts.string() }), ts.robject({ b: ts.string() })]),
    ).not.toThrow();
  });

  test('ts.allOf: skips lazy and non-object members', () => {
    // A lazy member could be anything; we can't statically check it and
    // shouldn't throw. The closed sibling alone is still constructable.
    expect(() =>
      ts.allOf([
        ts.lazy(() => ts.robject({ a: ts.string() })),
        ts.robject({ b: ts.string() }, { additionalProperties: false }),
      ]),
    ).not.toThrow();
  });

  test('ts.allOf: peeks through Definition to find object', () => {
    const inner = ts.def('Inner', ts.robject({ a: ts.string() }));
    expect(() =>
      ts.allOf([inner, ts.object({ c: ts.string() }, { additionalProperties: false })]),
    ).toThrow(/ts\.allOf.*"a"/);
  });

  test('ts.standalone: detects an unsatisfiable allOf hidden behind a lazy', () => {
    // The lazy hides the contradiction from the construction-time check,
    // but `ts.standalone` resolves it and the post-serialization sweep
    // catches the same pattern.
    const closed = ts.def('Closed', ts.object({ a: ts.string() }, { additionalProperties: false }));
    const builder = ts.def(
      'Builder',
      ts.allOf([ts.lazy(() => ts.robject({ b: ts.string() })), closed]),
    );
    expect(() => ts.standalone(builder, { $id: 'X' })).toThrow(
      /Schema serialization.*"b".*sibling branch/,
    );
  });
});

describe('dependentRequired', () => {
  // `{ start, end }` go together or not at all — the co-presence constraint the
  // keyword exists for. `transform` is unconstrained.
  const schema = ts.object(
    { start: ts.number(), end: ts.number(), transform: ts.object({ shift: ts.string() }) },
    { additionalProperties: false, dependentRequired: { start: ['end'], end: ['start'] } },
  );
  const validator = createValidatorFromSchema(schema, { $id: 'X' });
  const valid = (value: unknown): boolean => validator.validate(value).valid;

  test('accepts both keys together, neither, or an unconstrained sibling', () => {
    expect(valid({})).toBe(true);
    expect(valid({ transform: { shift: 'previous_period' } })).toBe(true);
    expect(valid({ start: 1, end: 2 })).toBe(true);
    expect(valid({ start: 1, end: 2, transform: { shift: 'previous_period' } })).toBe(true);
  });

  test('rejects one key of the pair without the other', () => {
    expect(valid({ start: 1 })).toBe(false);
    expect(valid({ end: 2 })).toBe(false);
    expect(valid({ start: 1, transform: { shift: 'previous_period' } })).toBe(false);
  });
});

describe('ts.taggedUnion', () => {
  function makeUnion() {
    const badge = ts.def('Badge', ts.robject({ '@x/badge': ts.string() }));
    const text = ts.def('Text', ts.robject({ '@x/text': ts.string() }));
    const fragment = ts.def('Fragment', ts.robject({ '@x/fragment': ts.null() }));
    return ts.def('Union', ts.taggedUnion([badge, text, fragment]));
  }

  test('serializes to dependentSchemas + propertyNames + min/maxProperties', () => {
    const doc = ts.standalone(makeUnion(), { $id: 'X', draft: 'draft/2019-09' });
    expect(doc.$defs.Union).toMatchObject({
      type: 'object',
      minProperties: 1,
      maxProperties: 1,
      propertyNames: { enum: ['@x/badge', '@x/text', '@x/fragment'] },
      dependentSchemas: {
        '@x/badge': { $ref: '#/$defs/Badge' },
        '@x/text': { $ref: '#/$defs/Text' },
        '@x/fragment': { $ref: '#/$defs/Fragment' },
      },
    });
  });

  test('accepts a matching variant and validates its content', () => {
    const v = createValidatorFromSchema(makeUnion(), { $id: 'X' });
    expect(v.validate({ '@x/badge': 'hi' }).valid).toBe(true);
    expect(v.validate({ '@x/text': 'hi' }).valid).toBe(true);
    expect(v.validate({ '@x/fragment': null }).valid).toBe(true);
  });

  test('rejects unknown variant keys via propertyNames', () => {
    const v = createValidatorFromSchema(makeUnion(), { $id: 'X' });
    const r = v.validate({ '@x/badg': 'typo' });
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.error.includes('@x/badg'))).toBe(true);
  });

  test('rejects multiple variant keys via maxProperties', () => {
    const v = createValidatorFromSchema(makeUnion(), { $id: 'X' });
    expect(v.validate({ '@x/badge': 'a', '@x/text': 'b' }).valid).toBe(false);
  });

  test('rejects empty object via minProperties', () => {
    const v = createValidatorFromSchema(makeUnion(), { $id: 'X' });
    expect(v.validate({}).valid).toBe(false);
  });

  test('validates variant content via dependentSchemas (bad type)', () => {
    const v = createValidatorFromSchema(makeUnion(), { $id: 'X' });
    const r = v.validate({ '@x/badge': 42 });
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.error.includes('string'))).toBe(true);
  });

  test('throws UnsatisfiableSchemaError on a branch that is not a single-keyed object', () => {
    expect(() => ts.taggedUnion([ts.string() as never])).toThrow(/single-keyed/);
  });

  test('throws UnsatisfiableSchemaError on duplicate variant keys', () => {
    const a = ts.def('A', ts.robject({ '@x/dup': ts.string() }));
    const b = ts.def('B', ts.robject({ '@x/dup': ts.number() }));
    expect(() => ts.taggedUnion([a, b])).toThrow(/duplicate variant key/);
  });
});

describe('ts.tuple', () => {
  const pair = () => ts.tuple([ts.string(), ts.number()]);

  test('accepts exactly the declared slots', () => {
    const v = createValidatorFromSchema(pair(), { $id: 'T' });
    expect(v.validate(['a', 1]).valid).toBe(true);
  });

  test('rejects a short tuple', () => {
    // `prefixItems` alone constrains only the items that are present, so
    // without `minItems` an empty or partial array would validate.
    const v = createValidatorFromSchema(pair(), { $id: 'T' });
    expect(v.validate([]).valid).toBe(false);
    expect(v.validate(['a']).valid).toBe(false);
  });

  test('rejects a trailing item', () => {
    const v = createValidatorFromSchema(pair(), { $id: 'T' });
    expect(v.validate(['a', 1, 'extra']).valid).toBe(false);
  });

  test('still type-checks each slot', () => {
    const v = createValidatorFromSchema(pair(), { $id: 'T' });
    expect(v.validate([1, 'a']).valid).toBe(false);
  });

  test('ts.array with a prefixItems option keeps an open tail', () => {
    // The `[head, ...rest]` shape `@expr/pipeline` uses — deliberately not a
    // closed tuple.
    const open = ts.array(ts.number(), { prefixItems: [ts.string()], minItems: 1 });
    const v = createValidatorFromSchema(open, { $id: 'T' });
    expect(v.validate(['a']).valid).toBe(true);
    expect(v.validate(['a', 1, 2, 3]).valid).toBe(true);
    expect(v.validate([]).valid).toBe(false);
  });
});
