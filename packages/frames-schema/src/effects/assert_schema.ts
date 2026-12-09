import { ts } from '@noemata/tinyschema';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import { queryValueExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import { workflowsDocument } from '../schema_documents.ts';
import { effectInputSchema, effectOperatorInputSchema, type EffectInput } from './effect_input.ts';

/** SQL evaluated per input row; NULL/empty string passes, other strings fail with that message. */
export type AssertOptions = { error: QueryValueExpressionText };
const assertProperties = { error: queryValueExpressionTextSchema };
const assertOptionsSchema = ts.robject(assertProperties);
export type ExprAssert = {
  '@expr/assert': EffectInput<AssertOptions>;
};
export type ExprAssertOperator = {
  '@expr/assert': AssertOptions | QueryValueExpressionText | EffectInput<AssertOptions>;
};
export const exprAssertSchema = ts.exact<ExprAssert>()(
  workflowsDocument.def(
    'ExprAssert',
    ts.robject(
      {
        '@expr/assert': effectInputSchema(assertOptionsSchema),
      },
      { additionalProperties: false },
    ),
  ),
);
export const exprAssertOperatorSchema = ts.exact<ExprAssertOperator>()(
  workflowsDocument.def(
    'ExprAssertOperator',
    ts.robject(
      {
        '@expr/assert': ts.oneOf([
          effectOperatorInputSchema(assertOptionsSchema),
          queryValueExpressionTextSchema,
        ]),
      },
      { additionalProperties: false },
    ),
  ),
);
