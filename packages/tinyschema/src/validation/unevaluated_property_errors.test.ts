import { expect, test } from 'vitest';
import { ts } from '../tiny_schema.ts';
import { createValidatorFromSchema, createValidatorFromJSONSchema } from './create_validator.ts';
import { coalesceSchemaErrors } from './coalesce.ts';

test('keeps missing fields and genuine typos in a composed object', () => {
  const fields = ts.def(
    'Fields',
    ts.object({ from: ts.string(), columns: ts.array(ts.string()) }, { required: ['from'] }),
  );
  const schema = ts.allOf([fields], { unevaluatedProperties: false });
  for (const validator of [
    createValidatorFromSchema(schema),
    createValidatorFromJSONSchema(ts.standalone(schema, { draft: 'draft/2019-09' })),
  ]) {
    const result = validator.validate({ columns: [], typo: true });
    expect({ valid: result.valid, issues: coalesceSchemaErrors(result.errors) }).toEqual({
      valid: false,
      issues: [
        { pointer: '', message: 'Instance does not have required property "from".' },
        { pointer: '', message: 'Unexpected property "typo"' },
      ],
    });
    expect(
      result.errors
        .filter((error) => error.keyword === 'false')
        .map((error) => error.instanceLocation),
    ).toEqual(['#/typo']);
  }
});

test('resolves cross-document references and escaped property names', () => {
  const library = ts.document({ $id: 'fields.json' });
  const fields = library.def(
    'Fields',
    ts.object(
      { 'start/~': ts.number(), end: ts.number() },
      { dependentRequired: { 'start/~': ['end'] } },
    ),
  );
  const root = ts.document({ $id: 'root.json' });
  const validator = root.toValidator({
    root: ts.robject({ nested: ts.allOf([fields], { unevaluatedProperties: false }) }),
  });
  expect(
    coalesceSchemaErrors(validator.validate({ nested: { 'start/~': 1, typo: true } }).errors),
  ).toEqual([
    { pointer: '/nested', message: 'Instance has "start/~" but does not have "end".' },
    { pointer: '/nested', message: 'Unexpected property "typo"' },
  ]);
});

test('does not borrow property declarations from union or conditional alternatives', () => {
  const first = ts.object({ first: ts.string() }, { required: ['first'] });
  const second = ts.object({ second: ts.string() }, { required: ['second'] });
  for (const conditional of [
    ts.oneOf([first, second]),
    ts.ifThenElse(ts.robject({ choose_first: ts.boolean(true) }), first, second),
  ]) {
    const validator = createValidatorFromSchema(
      ts.allOf([ts.robject({ required: ts.string() }), conditional], {
        unevaluatedProperties: false,
      }),
    );
    const result = validator.validate({ first: 1 });
    expect(result.valid).toBe(false);
    expect(result.errors.filter((error) => error.keyword === 'unevaluatedProperties')).toHaveLength(
      1,
    );
  }
});

test('keeps additionalProperties exclusions even when a sibling declares the field', () => {
  const schema = ts.allOf(
    [
      ts.robject({ required: ts.string() }, { additionalProperties: false }),
      ts.object({ value: ts.number() }),
    ],
    { unevaluatedProperties: false },
  );
  const validator = createValidatorFromSchema(schema);
  expect(coalesceSchemaErrors(validator.validate({ value: 1 }).errors)).toEqual([
    { pointer: '', message: 'Instance does not have required property "required".' },
    { pointer: '', message: 'Unexpected property "value"' },
  ]);
});
