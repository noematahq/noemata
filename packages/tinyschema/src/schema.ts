import type {
  FromJSONSchemaType,
  JSONSchemaAllOf,
  JSONSchemaArrayType,
  JSONSchemaFragmentBase,
  JSONSchemaObjectType,
  JSONSchemaType,
} from './json_schema.ts';
// `Document` is used only for identity checks and its `$id`; keep the import type-only.
import type { Document } from './document.ts';

const SCHEMA_SYMBOL = Symbol('Schema');
const DEFINITION_SYMBOL = Symbol('Definition');
const LAZY_SYMBOL = Symbol('Lazy');

export interface Schema<T = any> {
  readonly _T?: T;
  // Invariance guard: prevents widening Schema<T> assignments.
  readonly _I?: (value: T) => void;
}

export interface LazySchema<T = any> extends Schema<T> {}
/**
 * A named, referenceable schema produced by `ts.def()`. The brand below makes
 * `Definition` nominal: a plain `Schema` (e.g. the result of `ts.object()`)
 * lacks the `DEFINITION_SYMBOL` member and is therefore *not* assignable to
 * `Definition`, while a `Definition` remains assignable to `Schema`.
 */
export interface Definition<T = any> extends Schema<T> {
  readonly [DEFINITION_SYMBOL]: true;
}
export type FromSchema<TSchema extends Schema> = TSchema extends Schema<infer T> ? T : never;
export type SchemaFrom<T extends JSONSchemaType> = Schema<FromJSONSchemaType<T>>;

/**
 * Schema data can hold any JSON Schema properties.
 * Values can be primitives, arrays, objects, or nested SchemaBase instances.
 */
export type SchemaData = Record<string, unknown>;

export function isSchemaBase(value: unknown): value is SchemaBase {
  return value !== null && typeof value === 'object' && SCHEMA_SYMBOL in value;
}

export function isLazySchema(value: unknown): value is LazySchemaImpl {
  return isSchemaBase(value) && LAZY_SYMBOL in value;
}

export function isDefinitionSchema(value: unknown): value is DefinitionSchema {
  return isSchemaBase(value) && DEFINITION_SYMBOL in value;
}

/** Maximum number of nested `Definition` and `Lazy` wrappers to inspect. */
const UNWRAP_MAX_DEPTH = 16;

/**
 * Unwraps `Definition` and `Lazy` wrappers to the concrete schema. Returns
 * `null` for non-schema values. Set `resolveLazy` to `false` to stop at a lazy
 * wrapper without invoking its factory.
 */
export function unwrapSchema(
  schema: unknown,
  options?: { resolveLazy?: boolean },
): SchemaBase | null {
  const resolveLazy = options?.resolveLazy ?? true;
  let cursor: unknown = schema;
  for (let i = 0; i < UNWRAP_MAX_DEPTH; i++) {
    if (!isSchemaBase(cursor)) {
      return null;
    }
    if (isLazySchema(cursor)) {
      if (!resolveLazy) {
        return cursor;
      }
      cursor = cursor.resolve();
      continue;
    }
    if (isDefinitionSchema(cursor)) {
      cursor = cursor.getInnerSchema();
      continue;
    }
    return cursor;
  }
  return isSchemaBase(cursor) ? cursor : null;
}

export class SchemaBase<T = any> implements Schema<T> {
  readonly _T?: T;
  readonly _I?: (value: T) => void;
  readonly [SCHEMA_SYMBOL] = true as const;
  private readonly data: SchemaData;

  constructor(data: SchemaData) {
    this.data = data;
  }

  getData(): SchemaData {
    return this.data;
  }
}

export class DefinitionSchema<T = any> extends SchemaBase<T> implements Definition<T> {
  readonly name: string;
  protected readonly schema: SchemaBase<T>;

  /** Owning document. `Document.def` sets this value; `ts.def` leaves it unset. */
  readonly owner?: Document;

  readonly [DEFINITION_SYMBOL] = true as const;

  constructor(name: string, schema: SchemaBase<T>, owner?: Document) {
    super({});
    this.name = name;
    this.schema = schema;
    this.owner = owner;
  }

  getInnerSchema(): SchemaBase<T> {
    return this.schema;
  }
}

export class LazySchemaImpl<T = any> extends SchemaBase<T> implements LazySchema<T> {
  readonly [LAZY_SYMBOL] = true as const;
  private resolved: SchemaBase<T> | null = null;
  private resolving = false;
  private readonly factory: () => Schema<T>;

  constructor(factory: () => Schema<T>) {
    super({});
    this.factory = factory;
  }

  resolve(): SchemaBase<T> {
    if (this.resolved) {
      return this.resolved;
    }
    if (this.resolving) {
      throw new Error('Circular dependency detected in lazy schema that is not nameable');
    }
    this.resolving = true;
    // Clear the resolving flag after a factory error so a later call can retry.
    try {
      this.resolved = this.factory() as SchemaBase<T>;
    } finally {
      this.resolving = false;
    }
    return this.resolved;
  }
}

export type SchemaArrayType = Omit<JSONSchemaArrayType, 'items' | 'prefixItems'> & {
  items: Schema[];
  prefixItems?: Schema[];
};

export type SchemaFragmentBase = Omit<
  JSONSchemaFragmentBase,
  'not' | 'propertyNames' | 'if' | 'then' | 'else'
> & {
  not?: Schema;
  propertyNames?: Schema;
  if?: Schema;
  then?: Schema;
  else?: Schema;
};

export type SchemaObjectType = Omit<
  JSONSchemaObjectType,
  | 'properties'
  | 'additionalProperties'
  | 'patternProperties'
  | 'not'
  | 'propertyNames'
  | 'dependentSchemas'
> & {
  properties: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  patternProperties?: Record<string, Schema>;
  not?: Schema;
  propertyNames?: Schema;
  /** Requires related properties when a listed property is present. */
  dependentSchemas?: Record<string, Schema>;
};

export type SchemaAllOf = Omit<JSONSchemaAllOf, 'not'> & { not?: Schema };
