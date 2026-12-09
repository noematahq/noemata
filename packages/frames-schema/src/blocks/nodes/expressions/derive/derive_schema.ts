import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  expressionOperatorSchema,
  expressionSchema,
  type Expression,
  type ExpressionOperator,
} from '../index.ts';
import type { CELExpressionText } from '../cel/cel_schema.ts';
import { celExpressionTextSchema } from '../cel/cel_schema.ts';

/**
 * Column entries for `@expr/derive`. Each value is either:
 * - a string, treated as a CEL expression, or
 * - an {@link ExpressionOperator}, compiled with each source column
 *   exposed as a top-level context key.
 */
type ExprDeriveColumnRecord = Record<string, ExpressionOperator | CELExpressionText>;

const exprDeriveColumnRecordSchema = ts.exact<ExprDeriveColumnRecord>()(
  blocksDocument.def(
    'ExprDeriveColumnRecord',
    ts.object(
      {},
      {
        additionalProperties: ts.oneOf([
          celExpressionTextSchema,
          ts.lazy(() => expressionOperatorSchema),
        ]),
      },
    ),
  ),
);

interface ExprDeriveProps {
  as: ExprDeriveColumnRecord;
}
const exprDerivePropsSchema = ts.exact<ExprDeriveProps>()(
  blocksDocument.def('ExprDeriveProps', ts.robject({ as: exprDeriveColumnRecordSchema })),
);
export type ExprDeriveInput =
  [Expression, ExprDeriveProps] | ({ from: Expression } & ExprDeriveProps);
const exprDeriveInputSchema = ts.exact<ExprDeriveInput>()(
  blocksDocument.def(
    'ExprDeriveInput',
    ts.oneOf([
      ts.tuple([ts.lazy(() => expressionSchema), exprDerivePropsSchema]),
      ts.robject(
        { from: ts.lazy(() => expressionSchema), as: exprDeriveColumnRecordSchema },
        { additionalProperties: false },
      ),
    ]),
  ),
);

export type ExprDerive = {
  '@expr/derive': ExprDeriveInput;
};

export const exprDeriveSchema = ts.exact<ExprDerive>()(
  blocksDocument.def(
    'ExprDerive',
    ts.robject({
      '@expr/derive': exprDeriveInputSchema,
    }),
  ),
);

export type ExprDeriveOperator = {
  '@expr/derive': ExprDeriveProps | ExprDeriveInput;
};

// recursive via expressionOperatorSchema
export const exprDeriveOperatorSchema: Definition<ExprDeriveOperator> =
  ts.exact<ExprDeriveOperator>()(
    blocksDocument.def(
      'ExprDeriveOperator',
      ts.robject({
        '@expr/derive': operatorInputSchema(exprDerivePropsSchema, exprDeriveInputSchema),
      }),
    ),
  );
