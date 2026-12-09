import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

export type CELExpressionText = string;

export const celExpressionTextSchema = ts.exact<CELExpressionText>()(
  blocksDocument.def('CELExpressionText', ts.string()),
);

/**
 * `@expr/cel` — evaluate a CEL expression row-by-row against a
 * source table. Output is the resulting Arrow column together with
 * the source table that produced it, so downstream operators can
 * apply the column (as a boolean mask, a new derived column, …)
 * without re-fetching the source.
 *
 * Two-pass evaluation:
 * 1. Lex-scan the expression for top-level identifiers and subscribe
 *    to any that are bound in the surrounding runtime context.
 * 2. On every (source, context-value) emission, parse the CEL
 *    against the full schema (table columns + resolved context
 *    types) and evaluate per row.
 *
 * Columns shadow context variables on name collision.
 */
type ExprCELInputProps =
  | CELExpressionText
  | {
      expression: CELExpressionText;
    };

const exprCELInputPropsSchema = ts.exact<ExprCELInputProps>()(
  blocksDocument.def(
    'ExprCELInputProps',
    ts.oneOf([
      celExpressionTextSchema,
      ts.object(
        {
          expression: celExpressionTextSchema,
        },
        { required: ['expression'] },
      ),
    ]),
  ),
);

export type ExprCELInput = OperableExpressionInput<ExprCELInputProps>;

const exprCELInputSchema = ts.exact<ExprCELInput>()(
  blocksDocument.def('ExprCELInput', operableExpressionInputSchema(exprCELInputPropsSchema)),
);

export type ExprCEL = {
  '@expr/cel': ExprCELInput;
};

export const exprCELSchema = ts.exact<ExprCEL>()(
  blocksDocument.def(
    'ExprCEL',
    ts.robject({
      '@expr/cel': exprCELInputSchema,
    }),
  ),
);

export type ExprCELOperator = {
  '@expr/cel': ExprCELInputProps | ExprCELInput;
};

export const exprCELOperatorSchema = ts.exact<ExprCELOperator>()(
  blocksDocument.def(
    'ExprCELOperator',
    ts.robject({
      '@expr/cel': operatorInputSchema(exprCELInputPropsSchema, exprCELInputSchema),
    }),
  ),
);
