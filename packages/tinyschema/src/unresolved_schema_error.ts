/**
 * Thrown during serialization when a schema position holds `undefined` — a
 * subschema slot (a property, array item, combinator branch, tagged-union
 * variant, …) that resolved to nothing.
 *
 * This is almost always a *circular module-initialization* hazard rather than
 * an authoring mistake: one schema module referenced another's export at
 * construction time while that export was still `undefined` (its initializer
 * hadn't run yet), and the `undefined` was captured into the schema graph. It
 * is order-sensitive, so it can stay hidden under one module-evaluation order
 * (e.g. dev) and surface under another (e.g. a production bundle).
 *
 * We fail loudly here — naming the schema path — instead of emitting the
 * `undefined` slot into the JSON Schema, where a downstream validator
 * (`@cfworker/json-schema`) would later crash with a cryptic, stack-less
 * "Cannot destructure property '$ref' of 'r' as it is undefined". Wrap the
 * offending reference in `ts.lazy(() => ...)` to defer it past initialization.
 */
export class UnresolvedSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnresolvedSchemaError';
  }

  static is(value: unknown): value is UnresolvedSchemaError {
    return value instanceof UnresolvedSchemaError;
  }
}
