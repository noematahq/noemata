import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect, test } from 'vitest';
import type { Schema } from './schema.ts';
import { ts } from './tiny_schema.ts';
import { resolveSchemaAtPath } from './resolve_schema_at_path.ts';
import { resolveToTaggedUnion } from './tagged_union.ts';
import { GenericSchemaError } from './generic_schema_error.ts';
import { DuplicateDefinitionError } from './duplicate_definition_error.ts';
import {
  createValidatorFromJSONSchema,
  createValidatorFromSchema,
} from './validation/create_validator.ts';
import { UnsupportedSchemaKeywordError } from './unsupported_schema_keyword_error.ts';

function results(schema: Schema, values: readonly unknown[]) {
  const options = { strict: false, strictSchema: true, validateFormats: false };
  const older = new Ajv2019(options);
  const newer = new Ajv2020(options);
  older.addKeyword('suggestSortText');
  newer.addKeyword('suggestSortText');
  const draft2019 = older.compile(ts.standalone(schema, { draft: 'draft/2019-09' }));
  const draft2020 = newer.compile(ts.standalone(schema, { draft: 'draft/2020-12' }));
  const cfworker = createValidatorFromSchema(schema);
  return {
    ajv2019: values.map((value) => draft2019(value)),
    ajv2020: values.map((value) => draft2020(value)),
    cfworker: values.map((value) => cfworker.validate(value).valid),
  };
}

function check(schema: Schema, cases: readonly { value: unknown; valid: boolean }[]) {
  const expected = cases.map(({ valid }) => valid);
  expect(
    results(
      schema,
      cases.map(({ value }) => value),
    ),
  ).toEqual({
    ajv2019: expected,
    ajv2020: expected,
    cfworker: expected,
  });
}

test('nested applications bind the same parameter name lexically', () => {
  const list = ts.generic('List', { T: ts.any() }, ({ T }) => ts.array(T));
  const string = ts.string();
  const nested = list({ T: list({ T: string }) });
  check(nested, [
    { value: [['one'], ['two']], valid: true },
    { value: ['one'], valid: false },
    { value: [[1]], valid: false },
  ]);
  const json = JSON.stringify(ts.standalone(nested));
  expect(json).not.toMatch(/\$dynamic(?:Ref|Anchor)/);
});

test('forwards an outer argument to another generic and keeps sibling bindings independent', () => {
  const entry = ts.generic('Entry', { T: ts.any() }, ({ T }) => ts.robject({ value: T }));
  const pair = ts.generic('Pair', { T: ts.any(), U: ts.any() }, ({ T, U }) =>
    ts.robject({ left: entry({ T }), right: entry({ T: U }) }),
  );
  check(pair({ T: ts.string(), U: ts.number() }), [
    { value: { left: { value: 'a' }, right: { value: 1 } }, valid: true },
    { value: { left: { value: 1 }, right: { value: 'a' } }, valid: false },
    { value: { left: { value: 'a' }, right: { value: 'a' } }, valid: false },
  ]);
});

test('preserves overlapping oneOf groups supplied as generic arguments', () => {
  const choice = ts.generic('Choice', { T: ts.any() }, ({ T }) =>
    ts.oneOf([ts.string({ pattern: '^a' }), T]),
  );
  const argument = ts.oneOf([ts.string({ minLength: 2 }), ts.string({ maxLength: 4 })]);
  check(choice({ T: argument }), [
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

test('supports recursive applications with concrete arguments', () => {
  const tree: (args: { T: Schema }) => Schema = ts.generic('Tree', { T: ts.any() }, ({ T }) =>
    ts.object(
      { value: T, children: ts.array(tree({ T })) },
      { required: ['value'], additionalProperties: false },
    ),
  );
  const string = ts.string();
  check(tree({ T: string }), [
    { value: { value: 'root', children: [{ value: 'child' }] }, valid: true },
    { value: { value: 'root', children: [{ value: 1 }] }, valid: false },
    { value: { value: 'root', children: [{}] }, valid: false },
  ]);
  expect(Object.keys(ts.standalone(tree({ T: string })).$defs)).toEqual(['Tree']);
});

test('builds transitive and recursive named helpers separately for each application', () => {
  const metadata = ts.def('Metadata', ts.robject({ label: ts.string() }));
  const envelope = ts.generic('Envelope', { T: ts.any() }, ({ T }) => {
    const leaf = ts.def('Leaf', ts.robject({ value: T }, { additionalProperties: false }));
    const helper: Schema = ts.def(
      'Helper',
      ts.object({ leaf, next: ts.lazy(() => helper) }, { required: ['leaf'] }),
    );
    return ts.robject({ metadata, helper });
  });
  const schema = ts.robject({
    string: envelope({ T: ts.string() }),
    number: envelope({ T: ts.number() }),
  });
  const valid = {
    string: {
      metadata: { label: 's' },
      helper: { leaf: { value: 'x' }, next: { leaf: { value: 'y' } } },
    },
    number: { metadata: { label: 'n' }, helper: { leaf: { value: 1 } } },
  };
  check(schema, [
    { value: valid, valid: true },
    {
      value: { ...valid, number: { ...valid.number, helper: { leaf: { value: 'wrong' } } } },
      valid: false,
    },
    {
      value: {
        ...valid,
        string: { ...valid.string, helper: { leaf: { value: 'x' }, next: { leaf: { value: 1 } } } },
      },
      valid: false,
    },
  ]);
  expect(Object.keys(ts.standalone(schema).$defs)).toEqual([
    'Envelope',
    'Metadata',
    'Helper',
    'Leaf',
    'Envelope_2',
    'Helper_2',
    'Leaf_2',
  ]);
});

test('memoizes argument identities and keeps definition names local to each serialization', () => {
  let builds = 0;
  const list = ts.generic('List', { T: ts.any() }, ({ T }) => {
    builds++;
    return ts.array(T);
  });
  const string = ts.string();
  const application = list({ T: string });
  expect(list({ T: string })).toBe(application);
  expect(builds).toBe(0);
  const schema = ts.robject({ first: application, second: application });
  const before = ts.standalone(schema);
  ts.standalone(list({ T: ts.number() }));
  expect(ts.standalone(schema)).toEqual(before);
  expect({ builds, names: Object.keys(before.$defs) }).toEqual({ builds: 2, names: ['List'] });
});

test('uses an explicit definition as the application name without an alias', () => {
  const list = ts.generic('List', { T: ts.any() }, ({ T }) => ts.array(T));
  const string = ts.string();
  const schema = ts.robject({
    named: ts.def('Strings', list({ T: string })),
    reused: list({ T: string }),
  });
  expect(ts.standalone(schema)).toMatchObject({
    $defs: { Strings: { type: 'array', items: { type: 'string' } } },
    properties: { named: { $ref: '#/$defs/Strings' }, reused: { $ref: '#/$defs/Strings' } },
  });
  expect(Object.keys(ts.standalone(schema).$defs)).toEqual(['Strings']);
});

test('preserves argument and use-site constraints alongside every allOf member', () => {
  const item = ts.def('Text', ts.string({ pattern: '^a' }));
  const record = ts.generic('Record', { T: ts.any() }, ({ T }) =>
    ts.allOf(
      [
        ts.robject({ value: ts.defaults({ minLength: 3, description: 'Long text' }, T) }),
        ts.robject({ enabled: ts.boolean(true) }),
        ts.object({ count: ts.number({ minimum: 1 }) }),
      ],
      { unevaluatedProperties: false },
    ),
  );
  check(record({ T: item }), [
    { value: { value: 'abc', enabled: true, count: 1 }, valid: true },
    { value: { value: 'a', enabled: true }, valid: false },
    { value: { value: 'xyz', enabled: true }, valid: false },
    { value: { value: 'abc', enabled: false }, valid: false },
    { value: { value: 'abc', enabled: true, count: 0 }, valid: false },
    { value: { value: 'abc', enabled: true, extra: 1 }, valid: false },
  ]);
});

test('preserves tagged unions and their introspection inside a generic', () => {
  const choice = ts.generic('Choice', { T: ts.any() }, ({ T }) =>
    ts.taggedUnion([ts.robject({ some: T }), ts.robject({ none: ts.null() })]),
  );
  const value = ts.number();
  const application = choice({ T: value });
  expect(
    resolveToTaggedUnion(application)
      ?.getVariants()
      .map(({ key }) => key),
  ).toEqual(['some', 'none']);
  expect(resolveSchemaAtPath(application, ['some'], { some: 1 })).toBe(value);
  check(application, [
    { value: { some: 1 }, valid: true },
    { value: { none: null }, valid: true },
    { value: { some: 'wrong' }, valid: false },
    { value: { some: 1, none: null }, valid: false },
  ]);
});

test('retains cross-document arguments and reserves owned names before generic names', () => {
  const library = ts.document({ $id: 'library.json' });
  const word = library.def('Word', ts.string({ minLength: 2 }));
  const document = ts.document({ $id: 'root.json' });
  const list = ts.generic('List', { T: ts.any() }, ({ T }) => ts.array(T));
  const application = list({ T: word });
  const own = document.def('List', ts.number());
  const root = ts.robject({ list: application, own });
  const serialized = document.serializeWithDependencies({ root, draft: 'draft/2019-09' });
  expect(serialized.doc).toMatchObject({
    $defs: { List_2: { items: { $ref: 'library.json#/$defs/Word' } }, List: { type: 'number' } },
  });
  expect([...serialized.dependencies].map((doc) => doc.$id)).toEqual(['library.json']);
  const validator = document.toValidator({ root });
  expect([
    validator.validate({ list: ['ok'], own: 1 }).valid,
    validator.validate({ list: ['x'], own: 1 }).valid,
    validator.validate({ list: ['ok'], own: 'wrong' }).valid,
  ]).toEqual([true, false, false]);
  check(root, [
    { value: { list: ['ok'], own: 1 }, valid: true },
    { value: { list: ['x'], own: 1 }, valid: false },
  ]);
});

test('independent generic factories can reuse a name without sharing their bodies', () => {
  const left = ts.generic('SameName', { T: ts.any() }, ({ T }) => ts.robject({ left: T }));
  const right = ts.generic('SameName', { T: ts.any() }, ({ T }) => ts.robject({ right: T }));
  const string = ts.string();
  check(ts.robject({ a: left({ T: string }), b: right({ T: string }) }), [
    { value: { a: { left: 'x' }, b: { right: 'x' } }, valid: true },
    { value: { a: { left: 'x' }, b: { left: 'x' } }, valid: false },
  ]);
});

test('captures the argument map before the caller mutates it', () => {
  const box = ts.generic('Box', { T: ts.any() }, ({ T }) => ts.robject({ value: T }));
  const arguments_: { T: Schema } = { T: ts.string() };
  const application = box(arguments_);
  arguments_.T = ts.number();
  check(application, [
    { value: { value: 'x' }, valid: true },
    { value: { value: 1 }, valid: false },
  ]);
});

test('rejects missing, extra, and non-schema arguments at the JavaScript boundary', () => {
  const box = ts.generic('Box', { T: ts.any() }, ({ T }) => ts.robject({ value: T }));
  for (const arguments_ of [{}, { T: ts.string(), extra: ts.number() }, { T: 1 }]) {
    expect(() => Reflect.apply(box, undefined, [arguments_])).toThrow(GenericSchemaError);
  }
});

test('rejects unbounded specialization before a stack overflow', () => {
  const growing: (args: { T: Schema }) => Schema = ts.generic('Growing', { T: ts.any() }, ({ T }) =>
    ts.robject({ next: growing({ T: ts.array(T) }) }),
  );
  expect(() => ts.standalone(growing({ T: ts.string() }))).toThrow(GenericSchemaError);
  expect(() => ts.standalone(growing({ T: ts.string() }))).toThrow(/64 nested applications/);
});

test('rejects a body that consists only of its own recursive application', () => {
  const loop: (args: { T: Schema }) => Schema = ts.generic('Loop', { T: ts.any() }, ({ T }) =>
    loop({ T }),
  );
  expect(() => ts.standalone(loop({ T: ts.string() }))).toThrow(/child position/);
});

test('leaves dynamic-keyword spellings in literal data unchanged', () => {
  const data = {
    $dynamicRef: '#T',
    $dynamicAnchor: 'T',
    nested: { allOf: [{ $dynamicRef: '#T' }] },
    allOf: [
      { type: 'object', properties: { a: {} }, required: ['a'], additionalProperties: false },
      { type: 'object', properties: { b: {} }, required: ['b'] },
    ],
  };
  const literal = ts.defaults({ const: data, default: data, examples: [data] }, ts.object({}));
  const box = ts.generic('Box', { T: ts.any() }, ({ T }) => ts.robject({ value: T }));
  check(box({ T: literal }), [
    { value: { value: data }, valid: true },
    { value: { value: { $dynamicRef: '#Other' } }, valid: false },
  ]);
  expect(ts.standalone(box({ T: literal })).$defs.Box).toMatchObject({
    properties: { value: { const: data, default: data, examples: [data] } },
  });
  expect(createValidatorFromJSONSchema(ts.standalone(literal)).validate(data).valid).toBe(true);
});

test('rejects native dynamic keywords on the 2019-09 backend without changing 2020-12 output', () => {
  for (const child of [{ $dynamicRef: '#T' }, { $dynamicAnchor: 'T' }]) {
    const raw = { type: 'object' as const, properties: { child } };
    const schema = ts.raw(raw);
    expect(() => createValidatorFromJSONSchema(raw)).toThrow(UnsupportedSchemaKeywordError);
    expect(() => ts.standalone(schema, { draft: 'draft/2019-09' })).toThrow(
      UnsupportedSchemaKeywordError,
    );
    expect(ts.standalone(schema, { draft: 'draft/2020-12' })).toMatchObject(raw);
  }
});

test('rejects conflicting exported definition names, including lazily created helpers', () => {
  const document = ts.document({ $id: 'duplicates.json' });
  document.def('Same', ts.string());
  document.def('Same', ts.number());
  expect(() => document.serialize()).toThrow(DuplicateDefinitionError);

  const late = ts.document({ $id: 'late.json' });
  late.def('Same', ts.string());
  late.def(
    'Root',
    ts.lazy(() => late.def('Same', ts.number())),
  );
  expect(() => late.serialize()).toThrow(DuplicateDefinitionError);
});

test('escapes generic and helper names in JSON Pointers', () => {
  const box = ts.generic('Box/Value~', { T: ts.any() }, ({ T }) =>
    ts.robject({ value: ts.def('Helper/Value~', T) }),
  );
  check(box({ T: ts.number() }), [
    { value: { value: 1 }, valid: true },
    { value: { value: 'x' }, valid: false },
  ]);
});

test('the same local generic name can specialize differently in separate documents', () => {
  const box = ts.generic('Box', { T: ts.any() }, ({ T }) => ts.robject({ value: T }));
  const strings = ts.document({ $id: 'strings.json' });
  const numbers = ts.document({ $id: 'numbers.json' });
  const stringRoot = box({ T: ts.string() });
  const numberRoot = box({ T: ts.number() });
  const stringValidator = strings.toValidator({ root: stringRoot });
  const numberValidator = numbers.toValidator({ root: numberRoot });
  const values = [{ value: 'a' }, { value: 1 }];
  expect({
    strings: values.map((value) => stringValidator.validate(value).valid),
    numbers: values.map((value) => numberValidator.validate(value).valid),
  }).toEqual({ strings: [true, false], numbers: [false, true] });
});
