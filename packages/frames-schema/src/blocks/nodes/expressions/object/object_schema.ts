import type { Definition, Schema } from '@noemata/tinyschema';
import { isSchemaBase, ts, unwrapSchema } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/object` — the one property to build an object from. `T` is
 * the object the surrounding slot expects, so a decomposed slot offers its
 * declared keys at `key` and checks `value` against what that slot holds.
 *
 * Exactly one pair, and named positions rather than a `[key, value]` tuple:
 * both are what keep the shape unambiguous at a cursor. There is one schema to
 * complete against — two properties, no union arms — so an editor suggests
 * `key`/`value` and their types directly, and a validation failure names the
 * position that caused it instead of reporting every arm that didn't match.
 * A tuple could not carry a computed key either: an expression is itself an
 * object, which made `[{ "@expr/get": "k" }, v]` ambiguous with a list.
 *
 * A multi-key object is a merge of single pairs — that is `@expr/spread`'s job,
 * where a later part already wins on a duplicate key.
 *
 * Both positions are `ExpressibleValue` — the *unparameterized* `Expression`
 * — because this type is reachable from `Expression<T>`. Threading `T` back
 * through a nested `Expression<T>` would make the alias recursive in its own
 * parameter, which TypeScript can only measure as invariant (see
 * {@link ExpressibleValue}'s own note).
 *
 * @example
 * ```json
 * { "@expr/object": { "key": "name", "value": { "@expr/get_context": "userName" } } }
 * { "@expr/object": { "key": { "@expr/get_context": "field" }, "value": 1 } }
 * ```
 */
export type ExprObjectInput<T = Record<string, unknown>, K extends keyof T = keyof T> = {
  key: ExpressibleValue<K & string>;
  value: ExpressibleValue<T[K]>;
};

/**
 * The pair as one generic over its two positions, so the shape is declared once
 * and a slot only supplies what it narrows them to — the same arrangement the
 * polymorphic value bag uses.
 */
const exprObjectGeneric = ts.generic('ExprObject', { Key: ts.any(), Value: ts.any() }, (slots) =>
  ts.robject({ key: slots.Key, value: slots.Value }, { additionalProperties: false }),
);

/** Bind the pair's positions. Omitted slots stay unconstrained. */
function createExprObjectSchema(key: Schema, value: Schema): Schema {
  return exprObjectGeneric({ Key: key, Value: value });
}

/**
 * How a slot's own type narrows the pair. Passed in rather than imported: these
 * come from `expressible.ts`, which imports this module to build the expression
 * graph, and closing that cycle would bind the two modules' initialisation
 * order together.
 */
export interface ExprObjectSlotBindings {
  /** Wrap a derived position as its own `Expressible` definition, named `<slot><suffix>`. */
  expressible: (suffix: string, schema: Schema) => Schema;
  /** The shared `Expressible<string>`, for a record's free-form key. */
  freeKey: Schema;
}

/**
 * Read the object a slot holds and bind the pair to it, or `null` when the slot
 * says nothing to bind — a non-object, a tagged union like `Block`, or an
 * unconstrained `ts.any()`, all of which keep {@link sharedObjectInputSchema}
 * and so stay a `$ref` instead of a per-slot copy.
 *
 * - a **record** (`additionalProperties` is a schema, no declared `properties`)
 *   — any string key, and the record's value type. Exact.
 * - a **structured object** — the declared keys, and the union of their value
 *   types. Sound but not exact: it admits a key paired with a sibling's value
 *   type. The exact form is one branch per key, which on a wide object costs
 *   more in emitted bytes and in per-branch diagnostics than the pairing is
 *   worth.
 */
export function exprObjectSchemaForSlot(slot: Schema, bind: ExprObjectSlotBindings): Schema | null {
  const data = unwrapSchema(slot)?.getData();
  if (!data || data.type !== 'object') {
    return null;
  }
  const properties = (data.properties ?? {}) as Record<string, Schema>;
  const keys = Object.keys(properties);
  if (keys.length > 0) {
    return createExprObjectSchema(
      bind.expressible('PropertyKey', ts.string(keys)),
      // `anyOf`, not `oneOf`: sibling property types overlap constantly — a
      // plain `string`, an `ExpressibleString` and a table reference all admit
      // `"Model"` — and exactly-one rejects a value two of them accept.
      bind.expressible('Property', ts.anyOf(Object.values(properties))),
    );
  }
  const additional = data.additionalProperties;
  if (isSchemaBase(additional)) {
    return createExprObjectSchema(bind.freeKey, bind.expressible('Property', additional));
  }
  return null;
}

export type ExprObject<T = Record<string, unknown>> = {
  '@expr/object': ExprObjectInput<T>;
};

/**
 * The input schema for a slot whose value type says nothing about the object
 * being built — every shipped slot today. Shared, so a non-decomposing slot
 * emits a `$ref` rather than its own copy of the pair.
 */
// A generic instantiation's inferred `_T` is opaque to `ts.exact` — the
// `Definition<T>` annotation pins it structurally instead, as the other
// instantiated definitions do.
export const sharedObjectInputSchema: Definition<ExprObjectInput> = blocksDocument.def(
  'ExprObjectInput',
  ts.lazy(() => createExprObjectSchema(ts.any(), ts.any())),
);

export const exprObjectSchema = ts.exact<ExprObject>()(
  blocksDocument.def('ExprObject', ts.robject({ '@expr/object': sharedObjectInputSchema })),
);
