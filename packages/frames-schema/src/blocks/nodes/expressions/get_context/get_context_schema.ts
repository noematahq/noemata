import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/get_context`. A string key identifying the context value
 * to read.
 *
 * @example
 * ```json
 * { "@expr/get_context": "timerange" }
 * ```
 */
export type ExprGetContextInput = string;

export type ExprGetContext = {
  '@expr/get_context': ExprGetContextInput;
};

export const exprGetContextSchema = ts.exact<ExprGetContext>()(
  blocksDocument.def(
    'ExprGetContext',
    ts.robject({
      '@expr/get_context': ts.string(),
    }),
  ),
);
