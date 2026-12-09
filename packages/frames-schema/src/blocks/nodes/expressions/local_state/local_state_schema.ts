import { ts, type Definition, type JSONSchemaType, type Schema } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/** The fields that every form of {@link ExprLocalStateInput} accepts. */
interface ExprLocalStateFields<T> {
  /** Fallback value (may itself be an expression), used when absent/invalid. */
  defaults?: ExpressibleValue<T>;
  /**
   * Optional JSON Schema validating the value read from storage; a stored
   * value that fails (e.g. tampered or stale) is rejected and `defaults` is
   * used.
   */
  schema?: JSONSchemaType;
}

/** A value that each frame stores separately under `frame/<frameId>:<key>`. */
export interface ExprLocalStateKeyInput<T = unknown> extends ExprLocalStateFields<T> {
  key: string;
}

/** A value that every frame shares, stored under `id/<id>`. */
export interface ExprLocalStateIdInput<T = unknown> extends ExprLocalStateFields<T> {
  id: string;
}

/**
 * Input for `@expr/local_state`. A writable value JSON-encoded into
 * `localStorage`. The stored value is the source of truth; `defaults` is
 * only the fallback when the storage key is absent. `key` names a
 * frame-specific value, and `id` names a value shared by every frame. An
 * input has exactly one of them.
 */
export type ExprLocalStateInput<T = unknown> = ExprLocalStateKeyInput<T> | ExprLocalStateIdInput<T>;

/** What comes back out of storage is the expression's output, so `defaults` is the slot. */
export function exprLocalStateInputSchema(defaults: Schema): Schema<ExprLocalStateInput> {
  const keyed: Schema<ExprLocalStateKeyInput> = ts.object(
    { key: ts.string(), defaults, schema: ts.any() },
    { required: ['key'], additionalProperties: false },
  );
  const identified: Schema<ExprLocalStateIdInput> = ts.object(
    { id: ts.string(), defaults, schema: ts.any() },
    { required: ['id'], additionalProperties: false },
  );
  return ts.oneOf([keyed, identified]);
}

export type ExprLocalState<T = unknown> = {
  '@expr/local_state': ExprLocalStateInput<T>;
};

export const exprLocalStateSchema: Definition<ExprLocalState> = blocksDocument.def(
  'ExprLocalState',
  ts.robject({
    '@expr/local_state': blocksDocument.def(
      'ExprLocalStateInput',
      ts.lazy(() => exprLocalStateInputSchema(ts.any())),
    ),
  }),
);
