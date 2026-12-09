import { expect, test } from 'vitest';
import { createValidatorFromSchema, ts, UnsatisfiableSchemaError } from '@noemata/tinyschema';
import { withVariantsSchema } from './with_variants.ts';

const child = ts.def(
  'CompositionChild',
  ts.taggedUnion([ts.robject({ text: ts.string() }), ts.robject({ count: ts.number() })]),
);

test('preserves shared base fields and constraints when adding inline or structural children', () => {
  const common = ts.def(
    'CompositionCommon',
    ts.object({ title: ts.string(), enabled: ts.boolean() }, { required: ['title'] }),
  );
  const schema = withVariantsSchema(
    'CompositionInput',
    ts.allOf([
      common,
      ts.object(
        { limit: ts.number({ minimum: 1 }) },
        { dependentRequired: { limit: ['enabled'] } },
      ),
    ]),
    child,
    'child',
  );
  const validator = createValidatorFromSchema(schema);
  const cases = [
    { value: { title: 'Example', text: 'Hello' }, valid: true },
    { value: { title: 'Example', child: { count: 1 } }, valid: true },
    { value: { title: 'Example', enabled: true, limit: 1, count: 1 }, valid: true },
    { value: { text: 'Hello' }, valid: false },
    { value: { title: 'Example', enabled: true, limit: 0, count: 1 }, valid: false },
    { value: { title: 'Example', limit: 1, count: 1 }, valid: false },
    { value: { title: 'Example', text: 'Hello', unknown: true }, valid: false },
    { value: { title: 'Example', text: 'Hello', count: 1 }, valid: false },
    { value: { title: 'Example', text: 'Hello', child: { count: 1 } }, valid: false },
  ];
  expect(cases.map(({ value }) => validator.validate(value).valid)).toEqual(
    cases.map(({ valid }) => valid),
  );
  expect(JSON.stringify(ts.standalone(schema).$defs.CompositionInput)).toContain(
    '#/$defs/CompositionCommon',
  );
});

test.each(['text', 'child'])('rejects the %s key in a composed base', (key) => {
  const base = ts.lazy(() =>
    ts.allOf([ts.def('CollidingBase', ts.object({ [key]: ts.string() }))]),
  );
  const schema = withVariantsSchema(`Collision${key}`, base, child, 'child');
  expect(() => ts.standalone(schema)).toThrow(UnsatisfiableSchemaError);
  expect(() => ts.standalone(schema)).toThrow(`baseProps declares "${key}"`);
});
