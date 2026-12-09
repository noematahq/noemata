/**
 * A discriminated-union schema whose branches are single-keyed object
 * wrappers (e.g. `{ '@block/badge': … } | { '@block/box': … }`). Same
 * TypeScript shape as the equivalent `ts.oneOf`, but emits a JSON Schema
 * that makes the discriminator explicit so validators can descend into
 * exactly one branch on a key match.
 *
 * Serializes to:
 *
 *   {
 *     type: 'object',
 *     minProperties: 1, maxProperties: 1,
 *     propertyNames: { enum: [...variant keys] },
 *     dependentSchemas: {
 *       <key>: { $ref to the wrapper } | <inline wrapper>
 *     }
 *   }
 *
 * The single-property constraint matches the intent of the original
 * `oneOf([wrapper, ...])` form (each wrapper had only its own key)
 * while letting cfworker / vscode-json-languageservice both produce
 * a single diagnostic per bad input instead of one-per-branch noise.
 *
 * Use {@link ts.taggedUnion} to construct.
 *
 * `withBlockSchema` / `withExpressionSchema` peek inside this schema
 * to flatten their composition — the variant bodies need to coexist
 * in one object with baseProps keys, which `min/maxProperties: 1`
 * would otherwise forbid. See `with_block.ts`.
 */

import type { Schema } from './schema.ts';
import { SchemaBase, isSchemaBase, unwrapSchema } from './schema.ts';

export const TAGGED_UNION_SYMBOL = Symbol('TaggedUnion');

export interface TaggedUnionVariant {
  /** The discriminator key (e.g. `'@block/badge'`). */
  key: string;
  /**
   * The wrapper schema for this variant, as supplied to `ts.taggedUnion`.
   * Typically a `Definition` whose inner shape is
   * `{ properties: { [key]: <variantBody> }, required: [key] }`.
   */
  wrapper: SchemaBase;
  /**
   * The variant's body schema — the value of `wrapper.properties[key]`.
   * Computed once at construction so consumers (e.g. `withVariantsSchema`)
   * don't have to re-walk the wrapper.
   */
  body: Schema;
}

// Default `T = any` matches `SchemaBase<any>`, so `ts.taggedUnion`'s helper
// signature can widen the inferred element type to its return-type parameter
// without a `as never` cast at the construction site.
export class TaggedUnionSchema<T = any> extends SchemaBase<T> {
  readonly [TAGGED_UNION_SYMBOL] = true as const;
  private readonly variants: readonly TaggedUnionVariant[];

  constructor(variants: readonly TaggedUnionVariant[]) {
    super({});
    this.variants = variants;
  }

  getVariants(): readonly TaggedUnionVariant[] {
    return this.variants;
  }
}

export function isTaggedUnionSchema(value: unknown): value is TaggedUnionSchema {
  return isSchemaBase(value) && TAGGED_UNION_SYMBOL in value;
}

/**
 * Walk through `Definition` and `Lazy` wrappers to find a TaggedUnionSchema,
 * if the given schema ultimately is one. Returns `null` for any other shape.
 */
export function resolveToTaggedUnion(schema: Schema): TaggedUnionSchema | null {
  const cursor = unwrapSchema(schema);
  return cursor && TAGGED_UNION_SYMBOL in cursor ? (cursor as TaggedUnionSchema) : null;
}
