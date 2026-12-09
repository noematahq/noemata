import {
  resolveToTaggedUnion,
  isLazySchema,
  isDefinitionSchema,
  ts,
  UnsatisfiableSchemaError,
  unwrapSchema,
  type Definition,
  type Schema,
  type TaggedUnionSchema,
} from '@noemata/tinyschema';
import { blocksDocument } from '../../schema_documents.ts';

/**
 * Shared implementation behind `withBlockSchema` / `withExpressionSchema`.
 *
 * Both helpers compose a fixed `baseProps` schema with a "child" schema
 * that's expected to be either a tagged union of single-keyed wrappers
 * (the common case — `blockSchema` / `expressionSchema`) or some other
 * shape. When the child resolves to a tagged union, we emit a flat
 * object schema that promotes every variant key to a property, alongside
 * `baseProps` and a structural alternative (`{ block: … }` /
 * `{ expression: … }`). cfworker then descends into exactly one variant
 * body on a key match, producing crisp diagnostics; the previous
 * `allOf([baseProps, oneOf([…])])` shape forced it to try all 38+
 * branches at every position.
 *
 * The variant-body bag and the discriminator `oneOf` are emitted as two
 * shared `$defs` per `(taggedUnion, structuralKey)` pair so that each of
 * the ~10 callsites only contributes a tiny `allOf([baseProps, refBodies,
 * refDiscriminator])` def — eliminating the ~10× duplication a naïve
 * inline form produces.
 *
 * Falls back to the original `allOf` form when the child isn't a tagged
 * union, so the helper still handles future non-tagged child types.
 */

interface SharedDefs {
  bodies: Schema;
  discriminator: Schema;
}

// One pair of shared `$defs` per `(taggedUnion, structuralKey)`. The same
// `Block`/`Expression` tagged union is reached from every callsite, so this
// reduces to two shared defs per structural family — `BlockVariantBodies`,
// `BlockVariantDiscriminator`, `ExpressionVariantBodies`,
// `ExpressionVariantDiscriminator`.
const sharedDefsByUnion = new WeakMap<TaggedUnionSchema, Map<string, SharedDefs>>();

/**
 * Build a schema for `WithVariants<T, C>` — `baseProps` merged with
 * either an inline variant from the child (each `@…/X` key promoted to
 * an outer property) or the structural alternative `{ [structuralKey]: C }`.
 *
 * `name` is required and becomes the `$defs` key so the result lives at
 * a stable, caller-chosen location (e.g. `BlockBoxInput`, `BlockContextProps`).
 * Required because every callsite has a natural name following the
 * existing `Block<Kind>Input` / `Expr<Kind>Input` convention, and an
 * explicit choice keeps `packages/docs/schema/frame.json` readable and
 * diff-friendly.
 *
 * Base schemas must be open; the composed result rejects unevaluated properties.
 *
 * Called during cyclic module initialization; child resolution and shared
 * cache access remain deferred until serialization.
 */
export function withVariantsSchema(
  name: string,
  baseProps: Schema,
  childSchema: Schema,
  structuralKey: string,
): Definition {
  // Deferred via `ts.lazy` because the child is typically a `ts.lazy` itself
  // (circular module init means the tagged union isn't constructed yet at
  // the time this function is called).
  //
  // The lazy wraps a `ts.def(...)` so the resulting schema lives in `$defs`.
  // Any variant body that references back to this same composition (e.g.
  // `BlockContextProps` containing an `@block/context` key) is then a
  // `$ref` cycle — finite, valid JSON Schema — rather than an inlining
  // cycle the serializer can't break.
  return blocksDocument.def(
    name,
    ts.lazy(() => {
      const variants = resolveToTaggedUnion(childSchema);
      if (variants) {
        return composeFlat(baseProps, childSchema, variants, structuralKey);
      }
      // Fallback: the historical composition shape, preserved for any
      // future non-tagged-union child.
      return ts.allOf(
        [baseProps, ts.oneOf([childSchema, ts.robject({ [structuralKey]: childSchema })])],
        { unevaluatedProperties: false },
      );
    }),
  );
}

/**
 * Build a per-instance schema that references the shared variant-bodies
 * and discriminator `$defs` for the given `(variants, structuralKey)` pair,
 * combined with the caller's `baseProps`. `unevaluatedProperties: false` at
 * the `allOf` level catches typos by rejecting keys that none of the
 * members' `properties` evaluated.
 */
function composeFlat(
  baseProps: Schema,
  childUnion: Schema,
  variants: TaggedUnionSchema,
  structuralKey: string,
): Schema {
  const baseObject = unwrapSchema(baseProps);
  if (!baseObject) {
    // baseProps didn't resolve to a concrete SchemaBase — fall back to the
    // historical allOf composition. The caller still gets a working schema.
    return ts.allOf(
      [baseProps, ts.oneOf([childUnion, ts.robject({ [structuralKey]: childUnion })])],
      { unevaluatedProperties: false },
    );
  }
  assertNoCollision(baseProps, structuralKey, variants);

  const shared = getOrCreateSharedDefs(variants, childUnion, structuralKey);

  return ts.allOf([baseProps, shared.bodies, shared.discriminator], {
    unevaluatedProperties: false,
  });
}

/**
 * Build / retrieve the two shared `$defs` for a given tagged union and
 * structural key. Caching by union identity (not by structural-key string
 * alone) keeps two unrelated unions that happen to share a structural-key
 * cleanly separated.
 */
function getOrCreateSharedDefs(
  variants: TaggedUnionSchema,
  childUnion: Schema,
  structuralKey: string,
): SharedDefs {
  let byKey = sharedDefsByUnion.get(variants);
  if (!byKey) {
    byKey = new Map();
    sharedDefsByUnion.set(variants, byKey);
  }
  let cached = byKey.get(structuralKey);
  if (cached) return cached;

  let namedUnion = childUnion;
  while (isLazySchema(namedUnion)) {
    namedUnion = namedUnion.resolve();
  }
  const cap = isDefinitionSchema(namedUnion)
    ? namedUnion.name
    : structuralKey[0]!.toUpperCase() + structuralKey.slice(1);
  const variantList = variants.getVariants();

  const bodyProperties: Record<string, Schema> = { [structuralKey]: childUnion };
  for (const variant of variantList) {
    bodyProperties[variant.key] = variant.body;
  }
  const bodies = blocksDocument.def(`${cap}VariantBodies`, ts.object(bodyProperties));

  const discriminator = blocksDocument.def(
    `${cap}VariantDiscriminator`,
    ts.oneOf([
      ts.robject({ [structuralKey]: ts.any() }),
      ...variantList.map((v) => ts.robject({ [v.key]: ts.any() })),
    ]),
  );

  cached = { bodies, discriminator };
  byKey.set(structuralKey, cached);
  return cached;
}

function assertNoCollision(
  baseProps: Schema,
  structuralKey: string,
  variants: TaggedUnionSchema,
): void {
  const pending = [baseProps];
  const seen = new Set<Schema>();
  while (pending.length > 0) {
    const schema = unwrapSchema(pending.pop()!);
    if (!schema || seen.has(schema)) {
      continue;
    }
    seen.add(schema);
    const data = schema.getData();
    const properties = (data.properties as Record<string, Schema> | undefined) ?? {};
    if (structuralKey in properties) {
      throw new UnsatisfiableSchemaError(
        `withVariantsSchema: baseProps declares "${structuralKey}", which collides with the ` +
          `structural alternative key. Rename the baseProps key.`,
      );
    }
    for (const variant of variants.getVariants()) {
      if (variant.key in properties) {
        throw new UnsatisfiableSchemaError(
          `withVariantsSchema: baseProps declares "${variant.key}", which collides with a tagged-union ` +
            `variant key. Rename the baseProps key.`,
        );
      }
    }
    pending.push(...((data.allOf as readonly Schema[] | undefined) ?? []));
  }
}
