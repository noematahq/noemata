import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expression } from '../index.ts';
import { expressionSchema } from '../index.ts';

/**
 * Input for `@expr/combine_latest`. An array of expressions to be
 * resolved in parallel. The compiler emits an array containing the
 * latest value of each expression once all have emitted, then
 * re-emits whenever any inner expression emits.
 *
 * @example
 * ```json
 * {
 *   "@expr/combine_latest": [
 *     { "@expr/get_context": "a" },
 *     { "@expr/get_context": "b" }
 *   ]
 * }
 * ```
 */
export type ExprCombineLatestInput = Expression[];

const exprCombineLatestInputSchema = ts.exact<ExprCombineLatestInput>()(
  blocksDocument.def('ExprCombineLatestInput', ts.array(ts.lazy(() => expressionSchema))),
);

export type ExprCombineLatest = {
  '@expr/combine_latest': ExprCombineLatestInput;
};

export const exprCombineLatestSchema = ts.exact<ExprCombineLatest>()(
  blocksDocument.def(
    'ExprCombineLatest',
    ts.robject({
      '@expr/combine_latest': exprCombineLatestInputSchema,
    }),
  ),
);
