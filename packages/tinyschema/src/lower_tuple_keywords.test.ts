import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, test } from 'vitest';
import { Validator } from '@cfworker/json-schema';
import type { Schema } from './schema.ts';
import type { JSONSchemaType } from './json_schema.ts';
import { lowerTupleKeywords } from './lower_tuple_keywords.ts';
import { ts } from './tiny_schema.ts';

const options = { strict: true, strictTypes: false, strictTuples: false };

function validators(schema: Schema) {
  const doc = ts.standalone(schema, { $id: 'Test', draft: 'draft/2019-09' });
  const ajv = new Ajv2019(options);
  ajv.addKeyword('suggestSortText');
  return {
    ajv: ajv.compile(doc),
    cfworker: new Validator(doc, '2019-09'),
  };
}

describe('draft 2019-09 tuple serialization', () => {
  test.each([
    {
      name: 'closed tuple',
      schema: ts.tuple([ts.string(), ts.number()]),
      values: [[], ['a'], ['a', 1], ['a', 1, 2], [1, 'a'], null],
      expected: [false, false, true, false, false, false],
    },
    {
      name: 'open tuple with a typed tail',
      schema: ts.array(ts.number(), { prefixItems: [ts.string()], minItems: 1 }),
      values: [[], ['a'], ['a', 1, 2], ['a', 'b'], [1], null],
      expected: [false, true, true, false, false, false],
    },
    {
      name: 'open tuple without a tail schema',
      schema: ts.raw({ type: 'array', prefixItems: [{ type: 'string' }] }),
      values: [[], ['a'], ['a', 1, {}], [1]],
      expected: [true, true, true, false],
    },
    {
      name: 'nested tuple',
      schema: ts.array(ts.tuple([ts.string(), ts.tuple([ts.number()])])),
      values: [[], [['a', [1]]], [['a', []]], [['a', [1, 2]]], [['a', [1], 'extra']]],
      expected: [true, true, false, false, false],
    },
  ])('$name agrees with AJV 2020-12 and cfworker', ({ schema, values, expected }) => {
    const { ajv, cfworker } = validators(schema);
    const original = new Ajv2020(options).compile(ts.standalone(schema));
    expect({
      ajv2019: values.map((value) => ajv(value)),
      ajv2020: values.map((value) => original(value)),
      cfworker: values.map((value) => cfworker.validate(value).valid),
    }).toEqual({ ajv2019: expected, ajv2020: expected, cfworker: expected });
  });

  test('an empty tuple emits a valid 2019-09 schema', () => {
    const { ajv, cfworker } = validators(ts.tuple([]));
    const values = [[], [1], null];
    expect(values.map((value) => [ajv(value), cfworker.validate(value).valid])).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
  });

  test('lowers tuples introduced by generic specialization and recursive references', () => {
    const node: (args: { Value: Schema }) => Schema = ts.generic(
      'Node',
      { Value: ts.any() },
      ({ Value }) => ts.oneOf([Value, ts.robject({ nested: node({ Value }) })]),
    );
    const schema = ts.robject({
      strings: node({ Value: ts.tuple([ts.string()]) }),
      numbers: node({ Value: ts.tuple([ts.number()]) }),
    });
    const { ajv, cfworker } = validators(schema);
    const values = [
      { strings: ['a'], numbers: [1] },
      { strings: { nested: ['a'] }, numbers: { nested: { nested: [1] } } },
      { strings: [1], numbers: ['a'] },
      { strings: { nested: [] }, numbers: [1] },
      { strings: ['a'], numbers: [1, 2] },
    ];
    expect(values.map((value) => [ajv(value), cfworker.validate(value).valid])).toEqual([
      [true, true],
      [true, true],
      [false, false],
      [false, false],
      [false, false],
    ]);
  });

  test('only visits schema positions, including legacy schema containers', () => {
    const tuple = {
      type: 'array',
      prefixItems: [{ type: 'string' }],
      items: false,
    } satisfies JSONSchemaType;
    const lowered = { type: 'array', items: [{ type: 'string' }], additionalItems: false };
    const schema = {
      $defs: { Tuple: structuredClone(tuple) },
      definitions: { Tuple: structuredClone(tuple) },
      properties: { prefixItems: structuredClone(tuple) },
      patternProperties: { '^tuple$': structuredClone(tuple) },
      dependentSchemas: { tuple: structuredClone(tuple) },
      dependencies: { tuple: structuredClone(tuple), names: ['prefixItems'] },
      allOf: [structuredClone(tuple)],
      anyOf: [structuredClone(tuple)],
      oneOf: [structuredClone(tuple)],
      not: structuredClone(tuple),
      if: structuredClone(tuple),
      then: structuredClone(tuple),
      else: structuredClone(tuple),
      contains: structuredClone(tuple),
      contentSchema: structuredClone(tuple),
      items: [structuredClone(tuple)],
      additionalItems: structuredClone(tuple),
      unevaluatedItems: structuredClone(tuple),
      additionalProperties: structuredClone(tuple),
      unevaluatedProperties: structuredClone(tuple),
      propertyNames: structuredClone(tuple),
      enum: [structuredClone(tuple)],
      const: structuredClone(tuple),
      default: structuredClone(tuple),
      examples: [structuredClone(tuple)],
      customAnnotation: structuredClone(tuple),
    };
    lowerTupleKeywords(schema);
    expect(schema).toEqual({
      $defs: { Tuple: lowered },
      definitions: { Tuple: lowered },
      properties: { prefixItems: lowered },
      patternProperties: { '^tuple$': lowered },
      dependentSchemas: { tuple: lowered },
      dependencies: { tuple: lowered, names: ['prefixItems'] },
      allOf: [lowered],
      anyOf: [lowered],
      oneOf: [lowered],
      not: lowered,
      if: lowered,
      then: lowered,
      else: lowered,
      contains: lowered,
      contentSchema: lowered,
      items: [lowered],
      additionalItems: lowered,
      unevaluatedItems: lowered,
      additionalProperties: lowered,
      unevaluatedProperties: lowered,
      propertyNames: lowered,
      enum: [tuple],
      const: tuple,
      default: tuple,
      examples: [tuple],
      customAnnotation: tuple,
    });
  });

  test('leaves 2020-12 output and the source schema unchanged', () => {
    const schema = ts.tuple([ts.number()]);
    const before = ts.standalone(schema, { draft: 'draft/2020-12' });
    ts.standalone(schema, { draft: 'draft/2019-09' });
    expect(ts.standalone(schema, { draft: 'draft/2020-12' })).toEqual(before);
    expect(before).toMatchObject({ prefixItems: [{ type: 'number' }], items: false });
  });
});
