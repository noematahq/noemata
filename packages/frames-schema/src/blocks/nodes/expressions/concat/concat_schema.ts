import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expression } from '../index.ts';
import { expressionSchema } from '../index.ts';

/**
 * Input for `@expr/concat`. A tuple of two or more expressions, each
 * of which must resolve to an array. The compiler concatenates the
 * resolved arrays in order and re-emits whenever any of them changes.
 *
 * @example
 * ```json
 * {
 *   "@expr/concat": [
 *     { "@expr/get_context": "first" },
 *     { "@expr/get_context": "second" }
 *   ]
 * }
 * ```
 */
export type ExprConcatInput = [Expression, Expression, ...Expression[]];

const exprConcatInputSchema = ts.exact<ExprConcatInput>()(
  blocksDocument.def(
    'ExprConcatInput',
    ts.array(
      ts.lazy(() => expressionSchema),
      {
        minItems: 2,
      },
    ) as unknown as Schema<ExprConcatInput>,
  ),
);

export type ExprConcat = {
  '@expr/concat': ExprConcatInput;
};

export const exprConcatSchema = ts.exact<ExprConcat>()(
  blocksDocument.def(
    'ExprConcat',
    ts.robject({
      '@expr/concat': exprConcatInputSchema,
    }),
  ),
);
