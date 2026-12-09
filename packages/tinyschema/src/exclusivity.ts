import type { Schema } from './schema.ts';
import { ts } from './tiny_schema.ts';

/**
 * The `dependentSchemas` slice of a `ts.object`'s options. Spelled out rather
 * than `Pick<SchemaObjectType, …>` so the returned type names only exported
 * symbols and stays portable across project references.
 */
export type DependentSchemas = { dependentSchemas: Record<string, Schema> };

/**
 * Assert that `key` is only meaningful on its own: an instance carrying it may
 * carry none of `excluded`. Spread the result into a `ts.object`'s options.
 *
 * The case this exists for is a prop whose effect another prop silently
 * overrides — the reducer picks one and the other becomes inert, which reads to
 * an author as "my setting was ignored". Saying so in the schema turns that into
 * an authoring error at the position that caused it.
 *
 * ```ts
 * ts.object(
 *   { share: ts.string(), scheme: ts.string(), range: ts.array(ts.string()) },
 *   { ...mutuallyExclusive('share', ['scheme', 'range']) },
 * )
 * ```
 */
export function mutuallyExclusive(key: string, excluded: readonly string[]): DependentSchemas {
  return { dependentSchemas: { [key]: forbidAll(excluded) } };
}

/**
 * Assert that at most one of `keys` is present — the symmetric form, for props
 * that are alternatives to each other rather than one overriding the rest (a
 * block's `click` vs `link`, where each fixes a different interaction mode).
 */
export function atMostOneOf(keys: readonly string[]): DependentSchemas {
  return {
    dependentSchemas: Object.fromEntries(
      keys.map((key) => [key, forbidAll(keys.filter((other) => other !== key))]),
    ),
  };
}

/**
 * Matches an object carrying none of `keys`, failing **at the offending
 * property**. Forbidding each key in turn is what buys that: a single `not`
 * around "carries any of these" fails at the enclosing object, and an error with
 * no instance position is one the author-facing coalescer cannot attribute — it
 * surfaces as a complaint about the whole block, naming a property that is fine.
 */
function forbidAll(keys: readonly string[]): Schema {
  return ts.raw({
    type: 'object',
    properties: Object.fromEntries(keys.map((key) => [key, { not: {} }])),
  });
}

/**
 * A `propertyNames` schema that rejects `names`, for an object whose other
 * keys are open. `description` says what to use instead.
 */
export function forbiddenPropertyNames(
  names: readonly string[],
  description: string,
): Schema<string> {
  return ts.raw<string>({ type: 'string', not: { type: 'string', enum: [...names] }, description });
}
