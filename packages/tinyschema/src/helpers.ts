import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import type {
  JSONSchemaAnyOf,
  JSONSchemaBooleanType,
  JSONSchemaNullType,
  JSONSchemaNumberType,
  JSONSchemaOneOf,
  JSONSchemaStringType,
} from './json_schema.ts';
import type {
  SchemaFrom,
  Definition,
  LazySchema,
  Schema,
  SchemaObjectType,
  SchemaArrayType,
  SchemaAllOf,
  SchemaFragmentBase,
} from './schema.ts';
import { SchemaBase } from './schema.ts';

export type AllOfResolved<TSchemas extends readonly Schema[]> = TSchemas extends readonly [
  infer Head,
  ...infer Tail,
]
  ? Head extends Schema
    ? Tail extends readonly Schema[]
      ? Required<Head>['_T'] & AllOfResolved<Tail>
      : Required<Head>['_T']
    : unknown
  : unknown;

/** Expands object properties recursively, stopping after six levels. */
type DeepSimplify<T, D extends readonly unknown[] = []> = D['length'] extends 6
  ? T
  : T extends (...args: any[]) => any
    ? T
    : T extends object
      ? { [K in keyof T]: DeepSimplify<T[K], [...D, 0]> }
      : T;

/** Checks strict type identity using generic function signatures. */
type EqualIdentity<X, Y> =
  (<U>() => U extends DeepSimplify<X> ? 1 : 2) extends <U>() => U extends DeepSimplify<Y> ? 1 : 2
    ? true
    : false;

/** Detects unions with more than one member. */
type IsUnion<T, _Orig = T> = T extends any ? ([_Orig] extends [T] ? false : true) : false;

type IsOptional<T, K extends keyof T> = {} extends Pick<T, K> ? true : false;

type KeysExactlyMatch<X, Y> = [Exclude<keyof X, keyof Y>] extends [never]
  ? [Exclude<keyof Y, keyof X>] extends [never]
    ? true
    : false
  : false;

type OptionalitiesMatch<X, Y> = {
  [K in keyof X & keyof Y]: IsOptional<X, K & keyof X> extends IsOptional<Y, K & keyof Y>
    ? IsOptional<Y, K & keyof Y> extends IsOptional<X, K & keyof X>
      ? never
      : 'opt-mismatch'
    : 'opt-mismatch';
}[keyof X & keyof Y] extends never
  ? true
  : false;

type StructEqualValues<X, Y, D extends readonly unknown[]> = {
  [K in keyof X & keyof Y]: Equal<
    Exclude<X[K & keyof X], undefined>,
    Exclude<Y[K & keyof Y], undefined>,
    [...D, 0]
  > extends true
    ? never
    : 'value-mismatch';
}[keyof X & keyof Y] extends never
  ? true
  : false;

/**
 * Compares object types by keys, optionality, and recursively compared values.
 * Unions, arrays, functions, and types deeper than eight levels use strict
 * identity comparison.
 */
type Equal<X, Y, D extends readonly unknown[] = []> =
  IsUnion<X> extends true
    ? EqualIdentity<X, Y>
    : IsUnion<Y> extends true
      ? EqualIdentity<X, Y>
      : D['length'] extends 8
        ? EqualIdentity<X, Y>
        : [X, Y] extends [object, object]
          ? [X] extends [readonly unknown[]] | [(...args: any[]) => any]
            ? EqualIdentity<X, Y>
            : [Y] extends [readonly unknown[]] | [(...args: any[]) => any]
              ? EqualIdentity<X, Y>
              : [X] extends [Y]
                ? [Y] extends [X]
                  ? KeysExactlyMatch<X, Y> extends true
                    ? OptionalitiesMatch<X, Y> extends true
                      ? StructEqualValues<X, Y, D>
                      : false
                    : false
                  : false
                : false
          : EqualIdentity<X, Y>;

/**
 * Re-types a schema as `T` when its inferred type matches `T` exactly.
 * Currying lets TypeScript infer the schema type after the caller supplies `T`.
 * A mismatch adds a required diagnostic argument. Definition inputs retain
 * their `Definition` type.
 */
export interface ExactFactory {
  <T>(): <S extends Schema>(
    schema: S,
    ...check: Equal<T, Exclude<S['_T'], undefined>> extends true
      ? []
      : [
          mismatch: {
            readonly __schemaDoesNotMatchT: 'Schema does not match T exactly';
            readonly expected: T;
            readonly actual: Exclude<S['_T'], undefined>;
          },
        ]
  ) => S extends Definition ? Definition<T> : Schema<T>;
}

type OptionalObjectProperties<TProps extends Record<string, Schema>> = {
  [TK in keyof TProps]?: Required<TProps[TK]>['_T'];
};

type FromObject<
  TProps extends Record<string, Schema>,
  TRequired extends keyof TProps | undefined,
  TOptions extends Omit<SchemaObjectType, 'required' | 'properties' | 'type'>,
> = Schema<
  Omit<OptionalObjectProperties<TProps>, TRequired & keyof TProps> &
    Required<Pick<OptionalObjectProperties<TProps>, TRequired & keyof TProps>> &
    // additionalProperties: false/undefined => no extras
    ([TOptions['additionalProperties']] extends [false] | [undefined]
      ? {}
      : // additionalProperties: true => allow any extras
        [TOptions['additionalProperties']] extends [true]
        ? Record<string, unknown>
        : // additionalProperties: schema => extras are typed
          TOptions['additionalProperties'] extends Schema
          ? Record<string, Required<TOptions['additionalProperties']>['_T']>
          : {}) &
    ([TOptions['patternProperties']] extends [Record<string, Schema<infer PT>>]
      ? Record<string, PT>
      : {})
>;

export interface StringTypeHelper {
  <T extends Omit<JSONSchemaStringType, 'type'> = EmptyObject>(
    options?: T,
  ): SchemaFrom<T & { type: 'string' }>;
  <TConst extends string, T extends Omit<JSONSchemaStringType, 'type'> = EmptyObject>(
    value: TConst,
    options?: T,
  ): SchemaFrom<T & { const: TConst; type: 'string' }>;
  <const TConst extends string[], T extends Omit<JSONSchemaStringType, 'type'> = EmptyObject>(
    values: TConst,
    options?: T,
  ): SchemaFrom<T & { enum: TConst; type: 'string' }>;
}

export interface NumberTypeHelper {
  <T extends Omit<JSONSchemaNumberType, 'type'> = EmptyObject>(
    options?: T,
  ): SchemaFrom<T & { type: 'number' }>;
  <TConst extends number, T extends Omit<JSONSchemaNumberType, 'type'> = EmptyObject>(
    value: TConst,
    options?: T,
  ): SchemaFrom<T & { const: TConst; type: 'number' }>;
  <const TConst extends number[], T extends Omit<JSONSchemaNumberType, 'type'> = EmptyObject>(
    values: TConst,
    options?: T,
  ): SchemaFrom<T & { enum: TConst; type: 'number' }>;
}

export interface BooleanTypeHelper {
  <T extends Omit<JSONSchemaBooleanType, 'type'> = EmptyObject>(
    options?: T,
  ): SchemaFrom<T & { type: 'boolean' }>;
  <TConst extends boolean, T extends Omit<JSONSchemaBooleanType, 'type'> = EmptyObject>(
    value: TConst,
    options?: T,
  ): SchemaFrom<T & { const: TConst; type: 'boolean' }>;
  <const TConst extends boolean[], T extends Omit<JSONSchemaBooleanType, 'type'> = EmptyObject>(
    values: TConst,
    options?: T,
  ): SchemaFrom<T & { enum: TConst; type: 'boolean' }>;
}

export interface NullTypeHelper {
  <T extends Omit<JSONSchemaNullType, 'type'> = EmptyObject>(
    options?: T,
  ): SchemaFrom<T & { type: 'null' }>;
}

export interface AnyTypeHelper {
  <T = unknown>(options: SchemaFragmentBase): Schema<T>;
  <T = unknown>(): Schema<T>;
}

export interface ArrayTypeHelper {
  <TItems, T extends Omit<SchemaArrayType, 'items' | 'type'> = EmptyObject>(
    items: Schema<TItems>,
    options?: T,
  ): Schema<TItems[]>;
}

export interface TupleTypeHelper {
  <const TItems extends Schema[], T extends SchemaFragmentBase = EmptyObject>(
    items: TItems,
    options?: T,
  ): Schema<{
    [T in keyof TItems]: Required<TItems[T]>['_T'];
  }>;
}

type SlotSchemaMap = Record<string, Schema<any>>;

type SlotSchemasFor<TSlots extends Record<string, any>> = {
  [TK in keyof TSlots]: Schema<TSlots[TK]>;
};

/** Maps generic argument value types to the application's TypeScript type. */
export interface GenericTypeLambda<TSlots extends Record<string, any> = Record<string, any>> {
  readonly slots: TSlots;
  readonly type: any;
}

type SlotValues<S extends SlotSchemaMap> = {
  [TK in keyof S]: Required<S[TK]>['_T'];
};

type ApplyGenericTypeLambda<
  TLambda extends GenericTypeLambda,
  TSlots extends Record<keyof TLambda['slots'], unknown>,
> = (TLambda & { readonly slots: TSlots })['type'];

export interface GenericHelper {
  <
    S extends SlotSchemaMap = SlotSchemaMap,
    TLambda extends GenericTypeLambda<{ [TK in keyof S]: any }> = GenericTypeLambda<{
      [TK in keyof S]: any;
    }>,
  >(
    name: string,
    slots: S & SlotSchemasFor<TLambda['slots']>,
    cb: (slots: {
      [TK in keyof S]: S[TK];
    }) => Schema<any>,
  ): GenericSchemaFactory<TLambda, S>;
}

type ValidateSlotSchemas<S extends SlotSchemaMap, U extends Record<keyof S, Schema<any>>> = {
  [TK in keyof S]: Required<U[TK]>['_T'] extends Required<S[TK]>['_T']
    ? never
    : `Invalid slot schema for '${Extract<TK, string>}'`;
}[keyof S];

type EnsureValidSlotSchemas<S extends SlotSchemaMap, U extends Record<keyof S, Schema<any>>> = [
  ValidateSlotSchemas<S, U>,
] extends [never]
  ? U
  : never;

/** A named schema application factory constrained by its declared parameter types. */
export interface GenericSchemaFactory<
  TLambda extends GenericTypeLambda,
  S extends SlotSchemaMap = SlotSchemasFor<TLambda['slots']>,
> {
  <
    U extends {
      [TK in keyof S]: Schema<any>;
    },
  >(
    slots: EnsureValidSlotSchemas<S, U> & Record<Exclude<keyof U, keyof S>, never>,
  ): Definition<ApplyGenericTypeLambda<TLambda, SlotValues<U>>>;
}

type FromObjectAllOptional<TProps extends Record<string, Schema>> = Schema<
  OptionalObjectProperties<TProps>
>;

export interface ObjectTypeHelper {
  // Overload 1: No options - all properties are optional
  <TProps extends Record<string, Schema>>(properties: TProps): FromObjectAllOptional<TProps>;

  <TProps extends Record<string, Schema>>(
    properties: TProps,
  ): FromObject<TProps, never, EmptyObject>;

  <
    TProps extends Record<string, Schema>,
    const TRequired extends keyof TProps,
    T extends Omit<SchemaObjectType, 'required' | 'properties' | 'type'>,
  >(
    properties: TProps,
    options: T & { required: TRequired[] },
  ): FromObject<TProps, TRequired, T>;

  <
    TProps extends Record<string, Schema>,
    T extends Omit<SchemaObjectType, 'required' | 'properties' | 'type'>,
  >(
    properties: TProps,
    options: T,
  ): FromObject<TProps, never, T>;
}

export interface RequiredObjectTypeHelper {
  <
    TProps extends Record<string, Schema>,
    T extends Omit<SchemaObjectType, 'required' | 'properties' | 'type'> = EmptyObject,
  >(
    properties: TProps,
    options?: T,
  ): FromObject<TProps, keyof TProps & string, T>;
}

export interface OneOfHelper {
  <TSchema extends Array<Schema>, const T extends Omit<JSONSchemaOneOf, 'oneOf'> = EmptyObject>(
    schemas: TSchema,
    options?: T,
  ): Schema<Required<TSchema[number]>['_T']>;
}

/** Builds a union of single-keyed object wrappers using JSON Schema `dependentSchemas`. */
export interface TaggedUnionHelper {
  <TSchema extends Array<Schema>>(schemas: TSchema): Schema<Required<TSchema[number]>['_T']>;
}

export interface AnyOfHelper {
  <TSchema extends Array<Schema>, T extends Omit<JSONSchemaAnyOf, 'anyOf'> = EmptyObject>(
    schemas: TSchema,
    options?: T,
  ): Schema<Required<TSchema[number]>['_T']>;
}

export interface AllOfHelper {
  <const TSchema extends readonly Schema[], T extends Omit<SchemaAllOf, 'allOf'> = EmptyObject>(
    schemas: TSchema,
    options?: T,
  ): Schema<AllOfResolved<TSchema>>;
}

export interface LazyHelper {
  <T>(cb: () => Schema<T>): LazySchema<T>;
  <T>(cb: () => Definition<T>): LazySchema<T>;
}

/**
 * `if/then/else`: when a value satisfies `ifSchema`, it must also
 * satisfy `thenSchema`; otherwise it must satisfy `elseSchema`. The
 * resulting type is `TThen | TElse`. `ifSchema` is a runtime
 * discriminator and contributes nothing to the type.
 */
export interface IfThenElseHelper {
  <TThen, TElse>(
    ifSchema: Schema,
    thenSchema: Schema<TThen>,
    elseSchema: Schema<TElse>,
  ): Schema<TThen | TElse>;
}

export function createPrimitiveTypeHelper<T extends 'string' | 'number' | 'boolean'>(
  type: T,
): T extends 'string'
  ? StringTypeHelper
  : T extends 'number'
    ? NumberTypeHelper
    : BooleanTypeHelper;

export function createPrimitiveTypeHelper(type: 'string' | 'number' | 'boolean') {
  return (...args: unknown[]) => {
    if (!args.length) {
      return new SchemaBase({ type });
    }

    const c = typeof args[0] === type ? (args[0] as string | number | boolean) : undefined;
    const e = Array.isArray(args[0]) ? args[0] : undefined;

    const options = (typeof args[0] !== type && !Array.isArray(args[0]) ? args[0] : args[1]) ?? {};

    return new SchemaBase({
      ...options,
      ...(c !== undefined ? { const: c } : {}),
      ...(e !== undefined ? { enum: e } : {}),
      type,
    });
  };
}
