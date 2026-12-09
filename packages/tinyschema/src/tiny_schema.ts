import type { Required } from 'utility-types';
import type {
  AnyTypeHelper,
  AllOfResolved,
  AllOfHelper,
  AnyOfHelper,
  ArrayTypeHelper,
  BooleanTypeHelper,
  ExactFactory,
  IfThenElseHelper,
  LazyHelper,
  NullTypeHelper,
  NumberTypeHelper,
  ObjectTypeHelper,
  OneOfHelper,
  RequiredObjectTypeHelper,
  StringTypeHelper,
  GenericHelper,
  TaggedUnionHelper,
  TupleTypeHelper,
} from './helpers.ts';
import { createGeneric } from './generic_schema.ts';
import { UnsatisfiableSchemaError } from './unsatisfiable_schema_error.ts';
import { Document, type DocumentOptions } from './document.ts';
import { TaggedUnionSchema, type TaggedUnionVariant } from './tagged_union.ts';
import { createPrimitiveTypeHelper } from './helpers.ts';
import type {
  JSONSchemaAnyOf,
  JSONSchemaDraft,
  JSONSchemaDocument,
  JSONSchemaOneOf,
  JSONSchemaType,
} from './json_schema.ts';
import type {
  Definition,
  LazySchema,
  Schema,
  SchemaAllOf,
  SchemaArrayType,
  SchemaData,
  SchemaObjectType,
  SchemaFragmentBase,
} from './schema.ts';
import {
  DefinitionSchema,
  LazySchemaImpl,
  SchemaBase,
  isSchemaBase,
  unwrapSchema,
} from './schema.ts';
import { serializeDocument } from './serialize.ts';

interface DefinitionFactory {
  <T>(name: string, schema: Schema<T>): Definition<T>;
}

// ============================================================================
// TinySchema Interface
// ============================================================================

export interface TinySchema {
  def: DefinitionFactory;
  /**
   * Create a {@link Document}: a named collection of definitions that serialize
   * to one JSON Schema file. Definitions created via the returned document's
   * `def()` are owned by it, so references from other documents become
   * cross-document `$ref`s instead of inlined copies.
   */
  document(options: DocumentOptions): Document;
  exact: ExactFactory;
  const<T extends string | boolean | number>(value: T): T;
  enum<const T extends Array<string | boolean | number>>(...values: T): T;
  string: StringTypeHelper;
  boolean: BooleanTypeHelper;
  number: NumberTypeHelper;
  null: NullTypeHelper;
  object: ObjectTypeHelper;
  robject: RequiredObjectTypeHelper;
  array: ArrayTypeHelper;
  tuple: TupleTypeHelper;
  oneOf: OneOfHelper;
  anyOf: AnyOfHelper;
  allOf: AllOfHelper;
  /**
   * A closed external union with exactly one variant key. Use for single-key
   * wrappers; open discriminators composed with sibling fields need `oneOf`.
   */
  taggedUnion: TaggedUnionHelper;
  lazy: LazyHelper;
  any: AnyTypeHelper;
  ifThenElse: IfThenElseHelper;
  raw<T>(schema: JSONSchemaType): Schema<T>;
  /**
   * Copy the schema, but override with the given defaults.
   * Properties in `defaults` take precedence over the schema's properties.
   */
  defaults<T>(defaults: Partial<SchemaData>, schema: Schema<T>): Schema<T>;
  standalone(
    schema: Schema,
    options?: { $id?: string; draft?: JSONSchemaDraft },
  ): JSONSchemaDocument;
  /**
   * Creates a named schema factory with lexical arguments. Applications with
   * identical argument schema objects share one definition. The body is built
   * lazily, so recursive calls can refer to the same application. Parameter
   * schemas constrain TypeScript arguments; they do not add runtime assertions.
   * Use shared definitions outside the callback for argument-independent fields.
   */
  generic: GenericHelper;
}

// ============================================================================
// TinySchema Implementation
// ============================================================================

export const ts: TinySchema = {
  def<T>(name: string, schema: Schema<T>): Definition<T> {
    return new DefinitionSchema(name, schema as SchemaBase<T>);
  },

  document(options: DocumentOptions): Document {
    return new Document(options);
  },

  exact:
    <_T>() =>
    (schema: Schema, ..._check: unknown[]) =>
      schema as any,

  const<T extends string | boolean | number>(value: T): T {
    return value;
  },

  enum<const T extends Array<string | boolean | number>>(...values: T): T {
    return values;
  },

  string: createPrimitiveTypeHelper('string'),
  number: createPrimitiveTypeHelper('number'),
  boolean: createPrimitiveTypeHelper('boolean'),
  null: (options?: Record<string, unknown>) => new SchemaBase({ ...options, type: 'null' }),

  array<TItems>(
    items: Schema<TItems>,
    options?: Omit<SchemaArrayType, 'items' | 'type'>,
  ): Schema<TItems[]> {
    return new SchemaBase({
      ...options,
      type: 'array',
      items: items as SchemaBase<TItems>,
    });
  },

  /**
   * A fixed-length tuple. Closed on both ends — `minItems` pins the arity and
   * `items: false` rejects a tail — because `prefixItems` alone constrains only
   * the slots that happen to be present, so a short or overlong array would
   * otherwise validate against it. For a typed prefix with an open tail (an
   * `[head, ...rest]` shape), use `ts.array` with a `prefixItems` option.
   */
  tuple<const TItems extends Schema[]>(items: TItems, options?: SchemaFragmentBase) {
    return new SchemaBase({
      ...options,
      type: 'array',
      prefixItems: items,
      minItems: items.length,
      items: false,
    });
  },

  object(
    properties: Record<string, Schema>,
    options?: Omit<SchemaObjectType, 'type' | 'properties'>,
  ) {
    assertObjectSatisfiable(properties, options);
    return new SchemaBase({
      ...options,
      type: 'object',
      properties,
    });
  },

  robject(
    properties: Record<string, Schema>,
    options?: Omit<SchemaObjectType, 'type' | 'required' | 'properties'>,
  ) {
    return ts.object(properties, {
      ...options,
      required: Object.keys(properties),
    }) as any;
  },

  oneOf<TSchema extends Array<Schema>>(
    schemas: TSchema,
    options?: Omit<JSONSchemaOneOf, 'oneOf'>,
  ): Schema<Required<TSchema[number]>['_T']> {
    return new SchemaBase({
      ...options,
      oneOf: schemas as unknown as SchemaBase[],
    });
  },

  anyOf<TSchema extends Array<Schema>>(
    schemas: TSchema,
    options?: Omit<JSONSchemaAnyOf, 'anyOf'>,
  ): Schema<Required<TSchema[number]>['_T']> {
    return new SchemaBase({
      ...options,
      anyOf: schemas as unknown as SchemaBase[],
    });
  },

  allOf<const TSchema extends readonly Schema[]>(
    schemas: TSchema,
    options?: Omit<SchemaAllOf, 'allOf'>,
  ): Schema<AllOfResolved<TSchema>> {
    assertAllOfSatisfiable(schemas);
    return new SchemaBase({
      ...options,
      allOf: [...schemas] as SchemaBase[],
    });
  },

  taggedUnion(schemas) {
    const variants: TaggedUnionVariant[] = [];
    const seenKeys = new Set<string>();
    for (const wrapper of schemas) {
      const wrapperBase = wrapper as SchemaBase;
      const variant = extractTaggedUnionVariant(wrapperBase);
      if (variant === null) {
        throw new UnsatisfiableSchemaError(
          `ts.taggedUnion: branch is not a single-keyed object wrapper (expected one ` +
            `\`required\` key listed as the sole entry in \`properties\`). Use \`ts.oneOf\` for non-discriminated unions.`,
        );
      }
      if (seenKeys.has(variant.key)) {
        throw new UnsatisfiableSchemaError(
          `ts.taggedUnion: duplicate variant key "${variant.key}". Each branch must contribute a unique key.`,
        );
      }
      seenKeys.add(variant.key);
      variants.push(variant);
    }
    return new TaggedUnionSchema(variants);
  },

  lazy<T>(cb: () => Schema<T>): LazySchema<T> {
    return new LazySchemaImpl(cb);
  },

  generic: createGeneric,

  any(options?: SchemaFragmentBase) {
    return new SchemaBase((options ?? {}) as SchemaData);
  },

  ifThenElse(ifSchema: Schema, thenSchema: Schema, elseSchema: Schema) {
    return new SchemaBase({
      if: ifSchema as SchemaBase,
      then: thenSchema as SchemaBase,
      else: elseSchema as SchemaBase,
    });
  },

  raw<T>(schema: JSONSchemaType): Schema<T> {
    return new SchemaBase(schema as SchemaData);
  },

  defaults<T>(defaults: Partial<SchemaData>, schema: Schema<T>): Schema<T> {
    const base = schema as SchemaBase<T>;
    const data = base.getData();

    // If the schema has its own data (not a Definition or Lazy), merge directly
    if (Object.keys(data).length > 0) {
      return new SchemaBase({ ...data, ...defaults });
    }

    // For Definition or Lazy schemas, wrap in allOf to preserve the reference
    return new SchemaBase({
      allOf: [base],
      ...defaults,
    });
  },

  standalone(
    schema: Schema,
    options?: { $id?: string; draft?: JSONSchemaDraft },
  ): JSONSchemaDocument {
    // No `currentDoc`, so every reachable definition inlines — a self-contained
    // document regardless of any `owner` tags on the schemas.
    return serializeDocument({
      entryPoints: [],
      body: schema,
      $id: options?.$id ?? 'schema',
      draft: options?.draft,
    }).doc;
  },
};

/**
 * Recover the discriminator key + body schema from a single-keyed object
 * wrapper. The wrapper must have exactly one `properties` entry whose name
 * matches its single `required` entry — both conditions together guarantee
 * that the tagged union's serialized `propertyNames: { enum: [key] }` and
 * `maxProperties: 1` invariants match what the wrapper itself accepts.
 *
 * Returns the (key, wrapper, body) triple, or `null` when the schema isn't
 * a single-keyed object wrapper — the caller (`ts.taggedUnion`) raises a
 * clear error.
 */
function extractTaggedUnionVariant(schema: SchemaBase): TaggedUnionVariant | null {
  const cursor = unwrapSchema(schema);
  if (!cursor) {
    return null;
  }
  const data = cursor.getData();
  if (data.type !== 'object') return null;
  const required = (data.required as string[] | undefined) ?? [];
  const properties = (data.properties as Record<string, Schema> | undefined) ?? {};
  const propKeys = Object.keys(properties);
  if (required.length !== 1 || propKeys.length !== 1) return null;
  const key = required[0]!;
  if (key !== propKeys[0]) return null;
  return { key, wrapper: schema, body: properties[key]! };
}

/**
 * Eagerly reject the most common authoring mistake: an `additionalProperties:
 * false` object that requires a key absent from `properties`. No instance can
 * supply such a key (the closed schema rejects anything not in `properties`),
 * so it's almost certainly a typo. Covers both a `required` entry (nothing
 * validates) and a `dependentRequired` dependent (nothing with the trigger key
 * validates). Skipped when `additionalProperties` is anything other than the
 * literal `false` — the schema's still open enough that the key might come from
 * `patternProperties` or an outer `allOf`.
 */
function assertObjectSatisfiable(
  properties: Record<string, Schema>,
  options?: {
    required?: readonly string[];
    additionalProperties?: boolean | Schema;
    dependentRequired?: Record<string, readonly string[]>;
  },
): void {
  if (!options || options.additionalProperties !== false) {
    return;
  }
  const declared = new Set(Object.keys(properties));
  const declaredList = [...declared].sort().join(', ') || '(none)';
  const undeclared = (keys: readonly string[]): string[] =>
    keys.filter((key) => !declared.has(key));

  const requiredMissing = undeclared(options.required ?? []);
  if (requiredMissing.length > 0) {
    throw new UnsatisfiableSchemaError(
      `ts.object: required key${requiredMissing.length > 1 ? 's' : ''} [${requiredMissing.map((k) => `"${k}"`).join(', ')}] ` +
        `not declared in properties (declared: ${declaredList}), but additionalProperties: false ` +
        `rejects unknown keys — schema can't be satisfied by any instance.`,
    );
  }

  for (const [trigger, dependents] of Object.entries(options.dependentRequired ?? {})) {
    const dependentMissing = undeclared(dependents);
    if (dependentMissing.length > 0) {
      throw new UnsatisfiableSchemaError(
        `ts.object: dependentRequired["${trigger}"] names key${dependentMissing.length > 1 ? 's' : ''} ` +
          `[${dependentMissing.map((k) => `"${k}"`).join(', ')}] not declared in properties ` +
          `(declared: ${declaredList}), but additionalProperties: false rejects unknown keys — ` +
          `no instance carrying "${trigger}" can be satisfied.`,
      );
    }
  }
}

interface ConcreteObject {
  properties: Record<string, Schema>;
  required: readonly string[];
  additionalProperties: boolean | Schema | undefined;
}

/**
 * Resolve `schema` to a concrete object-typed view if possible, looking
 * through {@link DefinitionSchema}. Returns `null` for lazy schemas,
 * non-object schemas, and anything we can't safely peek into at
 * construction time. Lazy resolution is deliberately skipped — at the
 * point this runs the lazy may still be building (circular module init).
 */
function asConcreteObject(schema: Schema): ConcreteObject | null {
  const target = unwrapSchema(schema, { resolveLazy: false });
  if (!target || !isSchemaBase(target)) {
    return null;
  }
  // If the unwrap stopped at a still-lazy node, bail out — see comment above.
  const data = target.getData();
  if (data.type !== 'object' || !data.properties) {
    return null;
  }
  return {
    properties: data.properties as Record<string, Schema>,
    required: (data.required as readonly string[] | undefined) ?? [],
    additionalProperties: data.additionalProperties as boolean | Schema | undefined,
  };
}

/**
 * Detect the obvious form of an unsatisfiable `allOf`: one branch declares
 * `additionalProperties: false` while another branch (open or closed)
 * requires a key not in the closed branch's `properties`. Because the closed
 * branch rejects any key outside its own `properties`, the required key can
 * never be present and no instance can match both branches.
 *
 * Members that aren't direct object schemas (`oneOf`/`anyOf`/lazy/raw) are
 * skipped — they often supply their own keys via a discriminated union, and
 * we can't statically resolve them without risking recursion. Those cases
 * are typically the ones that should use `unevaluatedProperties: false` at
 * the `allOf` level instead.
 */
function assertAllOfSatisfiable(schemas: readonly Schema[]): void {
  const concretes = schemas.map((s) => asConcreteObject(s));
  const closed = concretes.filter(
    (c): c is ConcreteObject => c !== null && c.additionalProperties === false,
  );
  if (closed.length === 0) {
    return;
  }
  const requiredKeys = new Set<string>();
  for (const c of concretes) {
    if (!c) continue;
    for (const k of c.required) {
      requiredKeys.add(k);
    }
  }
  for (const c of closed) {
    const declared = new Set(Object.keys(c.properties));
    const missing = [...requiredKeys].filter((k) => !declared.has(k));
    if (missing.length === 0) continue;
    const declaredList = [...declared].sort().join(', ') || '(none)';
    throw new UnsatisfiableSchemaError(
      `ts.allOf: required key${missing.length > 1 ? 's' : ''} [${missing.map((k) => `"${k}"`).join(', ')}] ` +
        `come from a sibling branch but are not in this closed branch's properties (declared: ${declaredList}). ` +
        `Either add the missing key${missing.length > 1 ? 's' : ''} to the closed branch's properties, drop ` +
        `\`additionalProperties: false\` from it, or hoist the constraint to ` +
        `\`unevaluatedProperties: false\` on the \`allOf\` so the sibling's properties count as evaluated.`,
    );
  }
}
