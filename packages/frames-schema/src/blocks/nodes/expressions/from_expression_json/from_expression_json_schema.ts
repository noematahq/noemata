import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';

/**
 * An expression that returns another expression, directly or as JSON text.
 * The returned expression can read context, query the database, and write
 * state. Use only values from a source you control.
 *
 * @example
 * ```json
 * { "@expr/from_expression_json": { "@expr/get": "row.Definition" } }
 * ```
 */
export type ExprFromExpressionJSONInput = Expression;

export type ExprFromExpressionJSON = {
  '@expr/from_expression_json': ExprFromExpressionJSONInput;
};

export const exprFromExpressionJSONSchema = ts.exact<ExprFromExpressionJSON>()(
  blocksDocument.def(
    'ExprFromExpressionJSON',
    ts.robject({
      '@expr/from_expression_json': ts.lazy(() => expressionSchema),
    }),
  ),
);
