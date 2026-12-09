import { ts, type Schema } from '@noemata/tinyschema';

/**
 * A block's `as` declaration: which of its named outputs to publish into
 * the surrounding subtree context, and under what context keys. Additive —
 * it never changes how the block renders, only what a descendant (a `click`
 * drawer, a cell/link block) can bind to by name.
 *
 * `Out` is the block's closed vocabulary of output names (e.g.
 * `'visible' | 'selected' | 'all'` for `@block/table`). The shapes, and the
 * one arity-dependent overload of a bare string:
 *
 * - `string` — single-output shorthand: publish the block's *primary* output
 *   under this context key.
 * - `Out[]` — publish each listed output under its own name.
 * - `Partial<Record<Out, string>>` — publish `output → context key`, i.e. the
 *   left side names the output, the right side the context key it lands under.
 * - `Array<Out | Partial<Record<Out, string>>>` — mix the identity and rename
 *   forms in one list.
 *
 * A bare string is a *context key* at the top level (single-output shorthand)
 * but an *output name* inside a list — the same token means different things
 * by position. That is the deliberate cost of the compact form.
 */
export type As<Out extends string> =
  string | Partial<Record<Out, string>> | Array<Out | Partial<Record<Out, string>>>;

/**
 * Schema for {@link As}. The output names (list entries and record keys) are
 * constrained to `outputs`, so a typo binds nothing at author time rather than
 * silently at runtime; the context keys (the right-hand sides and the bare
 * single-output string) stay free author strings.
 *
 * The three top-level forms are disjoint by JSON type (string / object /
 * array), so a `oneOf` matches exactly one.
 */
export function asSchema<Out extends string>(outputs: readonly Out[]): Schema<As<Out>> {
  const outputName = ts.string([...outputs]);
  const renameRecord = ts.object(
    {},
    { additionalProperties: ts.string(), propertyNames: ts.string([...outputs]) },
  );
  return ts.oneOf([
    ts.string(),
    renameRecord,
    ts.array(ts.oneOf([outputName, renameRecord])),
  ]) as Schema<As<Out>>;
}

/**
 * Normalize an {@link As} declaration into an `output → context key` map. The
 * `primary` output receives the bare single-output string; list entries and
 * record keys map as written. Later entries win on a duplicate output name.
 */
export function resolveAs<Out extends string>(as: As<Out>, primary: Out): Map<Out, string> {
  if (typeof as === 'string') {
    return new Map([[primary, as]]);
  }
  // Normalize the bare-record form to a one-element list, so a single loop
  // handles list, mixed, and record uniformly.
  const result = new Map<Out, string>();
  for (const entry of Array.isArray(as) ? as : [as]) {
    if (typeof entry === 'string') {
      result.set(entry, entry);
      continue;
    }
    // `Object.entries` can't infer the value type off a generic mapped type, so
    // spell it out — keys are `Out`, values `string | undefined` (Partial).
    for (const [output, key] of Object.entries(entry) as [Out, string | undefined][]) {
      if (key !== undefined) {
        result.set(output, key);
      }
    }
  }
  return result;
}
