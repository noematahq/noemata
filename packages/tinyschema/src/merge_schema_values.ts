import lodashIsPlainObject from 'lodash-es/isPlainObject.js';
import { jsonTypesOf } from './json_types_of.ts';
import { unwrapSchema, type Schema } from './schema.ts';
import { resolveToTaggedUnion, type TaggedUnionSchema } from './tagged_union.ts';
import { resolveSchemaAtPath } from './resolve_schema_at_path.ts';

/** Narrowing wrapper — lodash's guard returns a bare `boolean`. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return lodashIsPlainObject(value);
}

/** The property schema for `key`, or `undefined` when unschema'd or undeclared. */
function propertySchemaOf(
  schema: Schema | undefined,
  key: string,
  value: unknown,
): Schema | undefined {
  return schema === undefined ? undefined : resolveSchemaAtPath(schema, [key], value);
}

/** One branch of a discriminated union, with its selecting keys and schema. */
interface UnionVariant {
  /** Keys a value must carry to select this variant — the tag, for an external variant. */
  keys: Set<string>;
  /** Schema used to merge values after selecting this variant. */
  schema: Schema;
}

/** The variants of a tagged union: each wrapper, selected by its tag. */
function taggedUnionVariants(union: TaggedUnionSchema): UnionVariant[] {
  return union.getVariants().map(({ key, wrapper }) => ({ keys: new Set([key]), schema: wrapper }));
}

/**
 * Return the object variants of a discriminated union: a tagged union, or a
 * `oneOf` schema. Return `undefined` for a `oneOf` with fewer than two
 * branches, no object branch, or object branches that share a selecting key.
 *
 * Schema unions use external variants such as `{ remote: … } | { local: … }`.
 * Required keys identify each branch; property keys are used when a branch has
 * no required keys. A tagged-union branch contributes each of its variants. A
 * branch of a non-object type, such as the short form `'remote'` or a list of
 * variants, is not a variant, because an object never matches it.
 */
function getDiscriminatedUnionVariants(schema: Schema | undefined): UnionVariant[] | undefined {
  if (schema === undefined) {
    return undefined;
  }
  const taggedUnion = resolveToTaggedUnion(schema);
  if (taggedUnion !== null) {
    return taggedUnionVariants(taggedUnion);
  }
  const normalizedSchema = unwrapSchema(schema)?.getData();
  if (!normalizedSchema) {
    return undefined;
  }

  const oneOf = normalizedSchema.oneOf as Schema[] | undefined;
  if (!Array.isArray(oneOf) || oneOf.length < 2) {
    return undefined;
  }

  // Collect required keys (or fallback to property keys) from each variant
  const variants: UnionVariant[] = [];
  for (const variant of oneOf) {
    const taggedBranch = resolveToTaggedUnion(variant);
    if (taggedBranch !== null) {
      variants.push(...taggedUnionVariants(taggedBranch));
      continue;
    }
    const variantSchema = unwrapSchema(variant)?.getData();
    if (!variantSchema) {
      return undefined;
    }
    const types = jsonTypesOf(variant);
    if (types !== 'any' && !types.has('object')) {
      continue;
    }

    const required = variantSchema.required as string[] | undefined;
    if (Array.isArray(required) && required.length > 0) {
      variants.push({ keys: new Set(required), schema: variant });
      continue;
    }

    const properties = variantSchema.properties as Record<string, unknown> | undefined;
    if (!properties || Object.keys(properties).length === 0) {
      return undefined;
    }
    variants.push({ keys: new Set(Object.keys(properties)), schema: variant });
  }

  if (variants.length === 0) {
    return undefined;
  }

  // Check if any variant's required keys overlap with another variant's
  for (let i = 0; i < variants.length; i++) {
    for (let j = i + 1; j < variants.length; j++) {
      for (const key of variants[i].keys) {
        if (variants[j].keys.has(key)) {
          // Overlapping required keys means this is NOT a discriminated union
          return undefined;
        }
      }
    }
  }

  return variants;
}

/**
 * The single variant `value` selects, or `undefined` when it selects none or is
 * ambiguous between several.
 */
function selectVariant(
  variants: UnionVariant[],
  value: Record<string, unknown>,
): UnionVariant | undefined {
  let selected: UnionVariant | undefined;
  for (const variant of variants) {
    const matches = [...variant.keys].every((key) =>
      Object.prototype.hasOwnProperty.call(value, key),
    );
    if (!matches) {
      continue;
    }
    if (selected !== undefined) {
      return undefined;
    }
    selected = variant;
  }
  return selected;
}

/**
 * Merge two objects at the same config node, checking for a discriminated
 * union at every node.
 *
 * An override that selects a different variant replaces the existing value.
 * Merging `{ user: {} }` with `{ instance_identity: … }` would leave both tags
 * present and match no variant. Merge overrides of the same variant to preserve
 * keys omitted from the overlay. Values that select no variant or
 * several variants also replace the existing value because their shapes may
 * differ.
 */
function mergeObjects(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  schema: Schema | undefined,
): Record<string, unknown> {
  const variants = getDiscriminatedUnionVariants(schema);
  if (variants === undefined) {
    return mergeProperties(existing, incoming, schema);
  }

  const existingVariant = selectVariant(variants, existing);
  if (existingVariant === undefined || existingVariant !== selectVariant(variants, incoming)) {
    return { ...incoming };
  }

  // Merge with the selected variant's schema so child keys resolve within it.
  return mergeProperties(existing, incoming, existingVariant.schema);
}

function mergeProperties(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  schema: Schema | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...existing };

  for (const key in incoming) {
    if (!Object.prototype.hasOwnProperty.call(incoming, key)) {
      continue;
    }
    const existingValue = result[key];
    const newValue = incoming[key];
    result[key] =
      isPlainObject(existingValue) && isPlainObject(newValue)
        ? mergeObjects(existingValue, newValue, propertySchemaOf(schema, key, incoming))
        : newValue;
  }

  return result;
}

/**
 * Deep merge multiple object layers with optional schema awareness.
 * - Plain objects are merged recursively
 * - Arrays and primitives are overridden (not merged)
 * - Later configs override earlier configs
 * - Discriminated unions are replaced when the incoming object *switches*
 *   variant and merged when it selects the same one — see {@link mergeObjects},
 *   which applies that rule at every node, the root included
 *
 * @param configs - Config objects to merge, later ones winning
 * @param schema - Optional TinySchema describing `configs`
 */
export function mergeSchemaValues(configs: object[], schema?: Schema): object {
  let result: Record<string, unknown> = {};

  for (const config of configs) {
    result = mergeObjects(result, { ...config }, schema);
  }

  return result;
}
