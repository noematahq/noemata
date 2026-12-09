import { describe, expect, it } from 'vitest';
import { createValidatorFromSchema, ts, type Schema } from '@noemata/tinyschema';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';

/**
 * `@expr/object` builds an object *from* the slot it sits in, so its key and
 * value positions carry that slot's type. These drive `asExpressibleSchema`
 * directly — the production path — over slot shapes that decompose (a record, a
 * structured object) and one that does not.
 */
function verdicts(slot: Schema, cases: unknown[]) {
  const validator = createValidatorFromSchema(slot, { $id: 'Slot' });
  return cases.map((value) => (validator.validate(value).valid ? 'accept' : 'reject'));
}

const obj = (input: unknown) => ({ '@expr/object': input });

describe('@expr/object in a record slot', () => {
  // `Record<string, number>` — any key, values must be numbers.
  const slot = asExpressibleSchema(
    'TestRecordOfNumber',
    ts.object(
      {},
      {
        additionalProperties: ts.number(),
      },
    ),
  );

  it('checks the value against the record’s value type', () => {
    expect(
      verdicts(slot, [obj({ key: 'a', value: 1 }), obj({ key: 'a', value: 'not a number' })]),
    ).toEqual(['accept', 'reject']);
  });

  it('admits an expression in either position', () => {
    expect(
      verdicts(slot, [
        obj({ key: { '@expr/get_context': 'field' }, value: 1 }),
        obj({ key: 'a', value: { '@expr/get_context': 'n' } }),
      ]),
    ).toEqual(['accept', 'accept']);
  });

  // Exactly one pair: a list of them is a merge, which `@expr/spread` does.
  it('rejects anything but a single `{ key, value }`', () => {
    expect(
      verdicts(slot, [
        obj(['a', 1]),
        obj({ key: 'a' }),
        obj({ key: 'a', value: 1, extra: 2 }),
        obj([{ key: 'a', value: 1 }]),
      ]),
    ).toEqual(['reject', 'reject', 'reject', 'reject']);
  });
});

describe('@expr/object in a structured-object slot', () => {
  // Keys are constrained to the declared ones; the value is their union, which
  // is sound but does not pair a key with its own type (see
  // `objectEntryPositions`).
  const slot = asExpressibleSchema(
    'TestStructured',
    ts.object({ label: ts.string(), count: ts.number() }),
  );

  it('constrains the key to the declared properties', () => {
    expect(
      verdicts(slot, [obj({ key: 'label', value: 'x' }), obj({ key: 'nope', value: 'x' })]),
    ).toEqual(['accept', 'reject']);
  });

  it('constrains the value to the union of property types', () => {
    expect(
      verdicts(slot, [obj({ key: 'count', value: 1 }), obj({ key: 'count', value: true })]),
    ).toEqual(['accept', 'reject']);
  });

  it('accepts a value belonging to a sibling key — the union is not paired', () => {
    expect(verdicts(slot, [obj({ key: 'label', value: 1 })])).toEqual(['accept']);
  });

  // Sibling property types overlap in practice (`string`, `ExpressibleString`
  // and a table reference all admit `"x"`), and a `oneOf` union would reject a
  // value that two of them accept.
  it('accepts a value that matches more than one property type', () => {
    const overlapping = asExpressibleSchema(
      'TestOverlapping',
      ts.object({ a: ts.string(), b: ts.string(['x', 'y']) }),
    );
    expect(verdicts(overlapping, [obj({ key: 'a', value: 'x' })])).toEqual(['accept']);
  });
});

describe('@expr/object in a slot that does not decompose', () => {
  const slot = asExpressibleSchema('TestAny', ts.any());

  it('leaves both positions unconstrained', () => {
    expect(
      verdicts(slot, [
        obj({ key: 'a', value: 1 }),
        obj({ key: 'a', value: 'anything' }),
        obj({ key: 'a', value: true }),
      ]),
    ).toEqual(['accept', 'accept', 'accept']);
  });
});
