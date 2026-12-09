import type { Observable } from 'rxjs';
import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/raw`. Accepts a pre-constructed `Observable`
 * (including `BehaviorSubject`) and passes it through as-is.
 *
 * This is a programmatic-only expression — it cannot appear in
 * serialized JSON payloads. Use it from block-to-block reducers
 * that need to inject an existing Observable into the context.
 */
type ExprRawInput = Observable<unknown>;

export type ExprRaw = {
  '@expr/raw': ExprRawInput;
};
// TODO: exclude from public JSON Schema
export const exprRawSchema: Definition<ExprRaw> = blocksDocument.def(
  'ExprRaw',
  ts.robject({
    '@expr/raw': ts.raw({}),
  }),
);
