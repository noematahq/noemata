import { expectTypeOf, test } from 'vitest';
import type { Simplify } from '@noemata/std-types/simplify.ts';
import { ts } from './tiny_schema.ts';
import { type FromSchema, type Schema, type Definition } from './schema.ts';
import type { GenericSchemaFactory, GenericTypeLambda } from './helpers.ts';

// ============================================================================
// ts.const() tests
// ============================================================================

test('ts.const literal hello', () => {
  const literal = ts.const('hello');
  expectTypeOf<typeof literal>().toEqualTypeOf<'hello'>();
});

test('ts.const literal mux', () => {
  const literal = ts.const('mux');
  expectTypeOf<typeof literal>().toEqualTypeOf<'mux'>();
});

// ============================================================================
// ts.string() tests
// ============================================================================

declare const stringSchema: ReturnType<typeof ts.string>;
test('ts.string maps to string', () => {
  expectTypeOf<FromSchema<typeof stringSchema>>().toEqualTypeOf<string>();
});

// ============================================================================
// ts.number() tests
// ============================================================================

declare const numberSchema: ReturnType<typeof ts.number>;
test('ts.number maps to number', () => {
  expectTypeOf<FromSchema<typeof numberSchema>>().toEqualTypeOf<number>();
});

// ============================================================================
// ts.boolean() tests
// ============================================================================

declare const booleanSchema: ReturnType<typeof ts.boolean>;
test('ts.boolean maps to boolean', () => {
  expectTypeOf<FromSchema<typeof booleanSchema>>().toEqualTypeOf<boolean>();
});

// ============================================================================
// ts.null() tests
// ============================================================================

declare const nullSchema: ReturnType<typeof ts.null>;
test('ts.null maps to null', () => {
  expectTypeOf<FromSchema<typeof nullSchema>>().toEqualTypeOf<null>();
});

// ============================================================================
// ts.enum() tests
// ============================================================================

test('ts.enum preserves tuple members', () => {
  const values = ts.enum('admin', 'user');
  // Important: not readonly (equivalent to `as const` but mutable)
  expectTypeOf<typeof values>().toEqualTypeOf<['admin', 'user']>();

  // Intended usage: embed into JSON Schema `enum`
  const roleSchema = ts.string(values);
  expectTypeOf<FromSchema<typeof roleSchema>>().toEqualTypeOf<'admin' | 'user'>();
});

test('ts.enum preserves tuple members (abc)', () => {
  const values = ts.enum('a', 'b', 'c');
  expectTypeOf<typeof values>().toEqualTypeOf<['a', 'b', 'c']>();

  const abcSchema = ts.string(values);
  expectTypeOf<FromSchema<typeof abcSchema>>().toEqualTypeOf<'a' | 'b' | 'c'>();
});

// ============================================================================
// ts.array() tests
// ============================================================================

const arrayOfStrings = ts.array(ts.string());
test('ts.array of strings maps to string[]', () => {
  expectTypeOf<FromSchema<typeof arrayOfStrings>>().toEqualTypeOf<string[]>();
});

const arrayOfNumbers = ts.array(ts.number());
test('ts.array of numbers maps to number[]', () => {
  expectTypeOf<FromSchema<typeof arrayOfNumbers>>().toEqualTypeOf<number[]>();
});

// ============================================================================
// ts.object() tests - required
// ============================================================================

const simpleObject = ts.object(
  { name: ts.string(), age: ts.number() },
  { required: ['name', 'age'] },
);
test('ts.object required fields are required', () => {
  expectTypeOf<Simplify<FromSchema<typeof simpleObject>>>().toEqualTypeOf<{
    name: string;
    age: number;
  }>();
});

test('ts.object preserves optional fields when some fields are required', () => {
  const schema = ts.object(
    { name: ts.string(), age: ts.number(), acknowledged: ts.boolean(true) },
    { required: ['name', 'acknowledged'] },
  );
  type Value = FromSchema<typeof schema>;
  expectTypeOf<Simplify<Value>>().toEqualTypeOf<{
    name: string;
    age?: number;
    acknowledged: true;
  }>();
  expectTypeOf<{ name: string; acknowledged: true }>().toExtend<Value>();
  expectTypeOf<{ name: string }>().not.toExtend<Value>();
  expectTypeOf<{ name: string; acknowledged: false }>().not.toExtend<Value>();
});

// ============================================================================
// ts.object() tests - with optional properties (no options argument)
// ============================================================================

const objectWithOptional = ts.object({ name: ts.string(), age: ts.number() });
test('ts.object without options makes all fields optional', () => {
  expectTypeOf<Simplify<FromSchema<typeof objectWithOptional>>>().toEqualTypeOf<{
    name?: string;
    age?: number;
  }>();
});

// ============================================================================
// ts.object() tests - with empty required array
// ============================================================================

const objectWithEmptyRequired = ts.object(
  { name: ts.string(), age: ts.number() },
  { required: [] },
);
test('ts.object with empty required array makes all fields optional', () => {
  expectTypeOf<Simplify<FromSchema<typeof objectWithEmptyRequired>>>().toEqualTypeOf<{
    name?: string;
    age?: number;
  }>();
});

// ============================================================================
// Schema<T> assignment tests
// ============================================================================

// These should compile without errors:

interface Foo {
  bar: 'mux';
}

const fooSchema = ts.object(
  {
    bar: ts.string('mux'),
  },
  { required: ['bar'] },
);

// FromSchema<typeof fooSchema> should be Foo
test('ts.object can infer Foo', () => {
  expectTypeOf<Simplify<FromSchema<typeof fooSchema>>>().toEqualTypeOf<Foo>();
});

interface User {
  name: string;
  email: string;
  age?: number;
}

const userSchema = ts.exact<User>()(
  ts.object(
    {
      name: ts.string(),
      email: ts.string(),
      age: ts.number(),
    },
    { required: ['name', 'email'] },
  ),
);
test('ts.object can be assigned to Schema<User>', () => {
  expectTypeOf<FromSchema<typeof userSchema>>().toEqualTypeOf<User>();
});

// ============================================================================
// ts.oneOf() tests
// ============================================================================

const unionSchema = ts.oneOf([ts.string(), ts.number()]);
test('ts.oneOf maps to union', () => {
  expectTypeOf<FromSchema<typeof unionSchema>>().toEqualTypeOf<string | number>();
});

test('ts.oneOf does not widen to missing union members', () => {
  const incompleteUnionSchema = ts.oneOf([ts.number()]);
  expectTypeOf(incompleteUnionSchema).toExtend<Schema<number>>();
  expectTypeOf(incompleteUnionSchema).not.toExtend<Schema<number | string>>();
});

// ============================================================================
// ts.anyOf() tests
// ============================================================================

const anyOfSchema = ts.anyOf([ts.boolean(), ts.string()]);
test('ts.anyOf maps to union', () => {
  expectTypeOf<FromSchema<typeof anyOfSchema>>().toEqualTypeOf<boolean | string>();
});

// ============================================================================
// ts.allOf() tests
// ============================================================================

const allOfSchema = ts.allOf([
  ts.object({ a: ts.string() }, { required: ['a'] }),
  ts.object({ b: ts.number() }, { required: ['b'] }),
]);
test('ts.allOf maps to intersection', () => {
  expectTypeOf(allOfSchema).toExtend<Schema<{ a: string } & { b: number }>>();
});

test('ts.allOf does not force unions to intersect internally', () => {
  type U = { node: { kind: 'node' } } | { '@frame/x': { kind: 'shorthand' } };

  const uSchema = ts.oneOf([
    ts.robject({ node: ts.object({ kind: ts.string('node') }, { required: ['kind'] }) }),
    ts.robject({ '@frame/x': ts.object({ kind: ts.string('shorthand') }, { required: ['kind'] }) }),
  ]);

  const withBindings = ts.allOf([
    ts.robject({ bindings: ts.object({}, { additionalProperties: true }) }),
    uSchema,
  ]);

  // Should accept either union branch (not require both)
  type WithBindingsT = FromSchema<typeof withBindings>;
  const _withNode: WithBindingsT = { bindings: {}, node: { kind: 'node' } };
  const _withShorthand: WithBindingsT = { bindings: {}, '@frame/x': { kind: 'shorthand' } };

  // @ts-expect-error - must include one union member
  const _missingNodeOrShorthand: WithBindingsT = { bindings: {} };
});

// ============================================================================
// Nested object tests
// ============================================================================

interface Address {
  street: string;
  city: string;
  zip?: string;
}

interface Person {
  name: string;
  address: Address;
}

const personSchema = ts.exact<Person>()(
  ts.object(
    {
      name: ts.string(),
      address: ts.object(
        {
          street: ts.string(),
          city: ts.string(),
          zip: ts.string(),
        },
        { required: ['street', 'city'] },
      ),
    },
    { required: ['name', 'address'] },
  ),
);
test('ts.object supports nested objects', () => {
  expectTypeOf<FromSchema<typeof personSchema>>().toEqualTypeOf<Person>();
});

// ============================================================================
// Complex nested types
// ============================================================================

interface ComplexType {
  users: User[];
  metadata: {
    version: string;
    count: number;
  };
  status: 'active' | 'inactive';
}

const complexSchema = ts.exact<ComplexType>()(
  ts.object(
    {
      users: ts.array(userSchema),
      metadata: ts.object(
        {
          version: ts.string(),
          count: ts.number(),
        },
        { required: ['version', 'count'] },
      ),
      status: ts.string(['active', 'inactive']),
    },
    { required: ['users', 'metadata', 'status'] },
  ),
);
test('ts.object supports nested arrays and enums', () => {
  expectTypeOf<FromSchema<typeof complexSchema>>().toEqualTypeOf<ComplexType>();
});

// ============================================================================
// ts.def() and Definition tests
// ============================================================================

interface RefFoo {
  bar: string;
}

const refFooDefinition = ts.def(
  'RefFoo',
  ts.object(
    {
      bar: ts.string(),
    },
    { required: ['bar'] },
  ),
);

test('ts.def creates a Definition', () => {
  expectTypeOf(refFooDefinition).toExtend<Definition<RefFoo>>();
  expectTypeOf(refFooDefinition).toExtend<Schema<RefFoo>>();
});

// ============================================================================
// ts.exact<T>() strict exact-match tests
// ============================================================================

interface StrictUser {
  name: string;
  email: string;
  age?: number;
}

test('ts.exact<T>() accepts a definition whose inferred type matches T exactly', () => {
  const def = ts.exact<StrictUser>()(
    ts.def(
      'StrictUser',
      ts.object(
        { name: ts.string(), email: ts.string(), age: ts.number() },
        { required: ['name', 'email'] },
      ),
    ),
  );
  // Preserves Definition branding while re-typing as Definition<T>.
  expectTypeOf(def).toExtend<Definition<StrictUser>>();
});

test('ts.exact<T>() accepts a bare schema and returns Schema<T>', () => {
  const schema = ts.exact<StrictUser>()(
    ts.object(
      { name: ts.string(), email: ts.string(), age: ts.number() },
      { required: ['name', 'email'] },
    ),
  );
  expectTypeOf(schema).toExtend<Schema<StrictUser>>();
  // A bare schema must NOT be widened to Definition.
  expectTypeOf(schema).not.toExtend<Definition<StrictUser>>();
});

test('ts.exact<T>() rejects a schema that omits an optional property of T', () => {
  // @ts-expect-error - schema's _T is { name: string; email: string }, missing optional `age`
  ts.exact<StrictUser>()(
    ts.object({ name: ts.string(), email: ts.string() }, { required: ['name', 'email'] }),
  );
});

test('ts.exact<T>() rejects a schema that adds an optional property not in T', () => {
  // @ts-expect-error - schema's _T carries an extra optional `extra` field
  ts.exact<StrictUser>()(
    ts.object(
      { name: ts.string(), email: ts.string(), age: ts.number(), extra: ts.string() },
      { required: ['name', 'email'] },
    ),
  );
});

test('ts.exact<T>() rejects a schema that promotes an optional property to required', () => {
  // @ts-expect-error - schema marks `age` as required; T declares it optional
  ts.exact<StrictUser>()(
    ts.object(
      { name: ts.string(), email: ts.string(), age: ts.number() },
      { required: ['name', 'email', 'age'] },
    ),
  );
});

test('ts.exact<T>() handles oneOf unions when each branch contributes its member exactly', () => {
  type FooOrBar = { kind: 'foo'; foo: string } | { kind: 'bar'; bar: number };

  const schema = ts.exact<FooOrBar>()(
    ts.oneOf([
      ts.object({ kind: ts.string('foo'), foo: ts.string() }, { required: ['kind', 'foo'] }),
      ts.object({ kind: ts.string('bar'), bar: ts.number() }, { required: ['kind', 'bar'] }),
    ]),
  );
  expectTypeOf(schema).toExtend<Schema<FooOrBar>>();
});

test('ts.exact<T>() rejects a oneOf that omits a union member', () => {
  type FooOrBar = { kind: 'foo'; foo: string } | { kind: 'bar'; bar: number };

  // @ts-expect-error - schema only covers the 'foo' branch
  ts.exact<FooOrBar>()(
    ts.oneOf([
      ts.object({ kind: ts.string('foo'), foo: ts.string() }, { required: ['kind', 'foo'] }),
    ]),
  );
});

test('ts.exact<T>() preserves Definition vs Schema branding through the assertion', () => {
  const fromDef = ts.exact<{ x: string }>()(ts.def('X', ts.robject({ x: ts.string() })));
  expectTypeOf(fromDef).toExtend<Definition<{ x: string }>>();

  const fromSchema = ts.exact<{ x: string }>()(ts.robject({ x: ts.string() }));
  expectTypeOf(fromSchema).toExtend<Schema<{ x: string }>>();
  expectTypeOf(fromSchema).not.toExtend<Definition<{ x: string }>>();
});

// ============================================================================
// ts.lazy() tests
// ============================================================================

interface TreeNode {
  value: string;
  children: TreeNode[];
}

// Forward annotation needed for the recursive `ts.lazy(() => treeNodeDef)`.
const treeNodeDef: Definition<TreeNode> = ts.exact<TreeNode>()(
  ts.def(
    'TreeNode',
    ts.robject({
      value: ts.string(),
      children: ts.array(ts.lazy(() => treeNodeDef)),
    }),
  ),
);

test('ts.lazy allows recursive types', () => {
  expectTypeOf(treeNodeDef).toExtend<Definition<TreeNode>>();
});

// ============================================================================
// ts.standalone() serialization tests
// ============================================================================

test('ts.standalone serializes to JSONSchemaDocument', () => {
  const schema = ts.object({ name: ts.string() }, { required: ['name'] });
  const doc = ts.standalone(schema, { $id: 'test' });

  expectTypeOf(doc).toMatchTypeOf<{ $id: string; $defs: Record<string, unknown> }>();
});

// ============================================================================
// Cyclical definition tests
// ============================================================================

interface FrameData {
  bindings: {
    foo: string;
  };
  node: Frame;
}

interface FramePanel {
  chrome: boolean;
  node: Frame;
}

type Frame = FrameData | FramePanel;

// Cyclical definitions need `Definition<T>` annotations as forward types
// for the `ts.lazy(() => …)` callbacks; the `ts.exact<T>()` wrapper still
// enforces strictness on each body.
const FrameData: Definition<FrameData> = ts.exact<FrameData>()(
  ts.def(
    'FrameData',
    ts.robject({
      bindings: ts.robject({
        foo: ts.string(),
      }),
      node: ts.lazy(() => Frame),
    }),
  ),
);

const FramePanel: Definition<FramePanel> = ts.exact<FramePanel>()(
  ts.def(
    'FramePanel',
    ts.robject({
      chrome: ts.boolean(),
      node: ts.lazy(() => Frame),
    }),
  ),
);

const Frame: Definition<Frame> = ts.exact<Frame>()(
  ts.def('Frame', ts.oneOf([FrameData, FramePanel])),
);

test('cyclical definitions work correctly', () => {
  expectTypeOf(Frame).toExtend<Definition<Frame>>();
  expectTypeOf(FrameData).toExtend<Definition<FrameData>>();
  expectTypeOf(FramePanel).toExtend<Definition<FramePanel>>();
});

// ============================================================================
// ts.generic() type-lambda tests
// ============================================================================

type GenericObj<TSlots extends { foo: string } = { foo: string }> = {
  foo: TSlots['foo'];
};

interface GenericObjLambda extends GenericTypeLambda<{ foo: string }> {
  readonly type: GenericObj<this['slots']>;
}

const schemaFactory: GenericSchemaFactory<GenericObjLambda> = ts.generic(
  'GenericObj',
  {
    foo: ts.string(),
  },
  (slot) =>
    ts.robject({
      foo: slot.foo,
    }),
);

const genericFoo = schemaFactory({ foo: ts.string('foo') });
const genericBar = schemaFactory({ foo: ts.string('bar') });

test('ts.generic applies slot bindings through type lambda', () => {
  expectTypeOf(genericFoo).toExtend<Schema<GenericObj<{ foo: 'foo' }>>>();
  expectTypeOf(genericBar).toExtend<Schema<GenericObj<{ foo: 'bar' }>>>();
  expectTypeOf(genericFoo).not.toExtend<Schema<GenericObj<{ foo: 'bar' }>>>();
  expectTypeOf(genericBar).not.toExtend<Schema<GenericObj<{ foo: 'foo' }>>>();
});

// @ts-expect-error slot `foo` must be string-compatible
schemaFactory({ foo: ts.number() });

// @ts-expect-error all generic parameters must be supplied
schemaFactory({});
// @ts-expect-error undeclared generic parameters are rejected
schemaFactory({ foo: ts.string(), typo: ts.number() });

interface ListType extends GenericTypeLambda<{ Item: unknown }> {
  readonly type: this['slots']['Item'][];
}
const list: GenericSchemaFactory<ListType> = ts.generic('List', { Item: ts.any() }, ({ Item }) =>
  ts.array(Item),
);
const literalList = list({ Item: ts.string('value') });
const nestedList = list({ Item: literalList });
test('nested generics retain literal argument types', () => {
  expectTypeOf<typeof nestedList>().toExtend<Schema<'value'[][]>>();
  expectTypeOf<typeof nestedList>().not.toExtend<Schema<number[][]>>();
});
