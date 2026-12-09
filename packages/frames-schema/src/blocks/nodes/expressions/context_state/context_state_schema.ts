import { ts, type Definition } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/context_state`. A reference to a writable state slot
 * declared in a surrounding `@block/context`.
 *
 * Progressive schema:
 *
 * - **string shorthand** (`{ "@expr/context_state": "theme" }`) — the
 *   string is the context key.
 * - **object form** (`{ "@expr/context_state": { "key": "theme" } }`) —
 *   identical, room to grow.
 *
 * Unlike `@expr/get_context` — which reads a context value read-only —
 * this resolves the backing `Subject`, so a control bound to it can read
 * *and* write the shared state. An undeclared key throws
 * `ContextKeyNotFoundError`; a key bound to a computed (non-`Subject`)
 * value resolves read-only.
 *
 * The slot is created elsewhere — an `@expr/state` / `@expr/local_state` /
 * `@expr/url_state` registered in a `@block/context` `extend`, which owns
 * its scope and lifecycle. `@expr/context_state` only references it.
 */
export type ExprContextStateInput =
  | string
  | {
      /** Context key of the state slot to bind to. */
      key: string;
    };

const exprContextStateInputSchema: Definition<ExprContextStateInput> = blocksDocument.def(
  'ExprContextStateInput',
  ts.oneOf([
    ts.string(),
    ts.object({ key: ts.string() }, { required: ['key'], additionalProperties: false }),
  ]),
);

export type ExprContextState = {
  '@expr/context_state': ExprContextStateInput;
};

export const exprContextStateSchema: Definition<ExprContextState> = blocksDocument.def(
  'ExprContextState',
  ts.robject({
    '@expr/context_state': exprContextStateInputSchema,
  }),
);

/** Resolve the context key from either shorthand or object form. */
export function contextStateKey(input: ExprContextStateInput): string {
  return typeof input === 'string' ? input : input.key;
}
