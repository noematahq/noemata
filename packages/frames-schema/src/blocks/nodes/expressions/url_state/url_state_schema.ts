import { ts, type Definition, type JSONSchemaType, type Schema } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * A writable value projected onto the URL query string. The URL is the source
 * of truth; `defaults` is only the fallback when the param is absent.
 *
 * Because the URL is attacker-controllable (via a crafted link), the decoded
 * value is validated against `schema` and rejected (falling back to `defaults`)
 * if it does not match — so a `schema` is **required** for the opaque value
 * form. Self-validating codecs (e.g. `timerange`) supply their own validation
 * and omit it.
 */
export type ExprUrlStateInput<T = unknown> = ExprUrlStateValue<T> | ExprUrlStateTimerange;

/** Opaque value in a single query param named `key`; `schema` validates it. */
interface ExprUrlStateValue<T = unknown> {
  /** The query param name. */
  key: string;
  /** JSON Schema the decoded value must match; invalid values fall back to `defaults`. */
  schema: JSONSchemaType;
  /** Single-slot passthrough. Defaults to `json` when omitted. */
  codec?: 'json';
  /** Fallback value (may itself be an expression), used when absent/invalid. */
  defaults?: ExpressibleValue<T>;
  /** How a write updates history. Defaults to `push` (back button reverts it). */
  history?: 'push' | 'replace';
}

/** A range spread across readable `from` / `to` params; the codec validates. */
interface ExprUrlStateTimerange {
  codec: 'timerange';
  /**
   * Namespace prefix. Omit it for the single primary range (bare `from` / `to`);
   * set it for secondary ranges (`bg.from` / `bg.to`).
   */
  key?: string;
  /** Fallback value (may itself be an expression), used when absent. */
  defaults?: unknown;
  /** How a write updates history. Defaults to `push` (back button reverts it). */
  history?: 'push' | 'replace';
}

/**
 * A `Timerange` whatever position it sits in, so its `defaults` is a
 * `Timerange` rather than the slot type — nothing here is parameterized, and a
 * shared definition keeps every narrowed instantiation a `$ref`.
 */
const exprUrlStateTimerangeSchema: Definition<ExprUrlStateTimerange> = blocksDocument.def(
  'ExprUrlStateTimerange',
  ts.object(
    {
      codec: ts.string(ts.enum('timerange')),
      key: ts.string(),
      defaults: ts.any(),
      history: ts.string(ts.enum('push', 'replace')),
    },
    { required: ['codec'], additionalProperties: false },
  ),
);

/**
 * What comes back out of the URL is the expression's output, so the value
 * form's `defaults` is the slot.
 */
export function exprUrlStateInputSchema(defaults: Schema): Schema<ExprUrlStateInput> {
  return ts.oneOf([
    ts.object(
      {
        key: ts.string(),
        schema: ts.any(),
        codec: ts.string(ts.enum('json')),
        defaults,
        history: ts.string(ts.enum('push', 'replace')),
      },
      { required: ['key', 'schema'], additionalProperties: false },
    ),
    exprUrlStateTimerangeSchema,
  ]);
}

export type ExprUrlState<T = unknown> = {
  '@expr/url_state': ExprUrlStateInput<T>;
};

export const exprUrlStateSchema: Definition<ExprUrlState> = blocksDocument.def(
  'ExprUrlState',
  ts.robject({
    '@expr/url_state': blocksDocument.def(
      'ExprUrlStateInput',
      ts.lazy(() => exprUrlStateInputSchema(ts.any())),
    ),
  }),
);
