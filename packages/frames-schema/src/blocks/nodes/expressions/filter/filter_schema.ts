import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';

/**
 * Input for `@expr/filter`. Applies a row-level CEL predicate to a
 * `Table` source. `where` resolves to a CEL expression string
 * (`x > 0`, `is_null(y)`, `coalesce(z, 0) > 1`); rows for which the
 * predicate evaluates to true are kept. Null predicates exclude
 * the row (SQL `WHERE` semantics).
 */
type ExprFilterInputProps = {
  where: ExpressibleString;
};

const exprFilterInputPropsSchema = ts.exact<ExprFilterInputProps>()(
  blocksDocument.def(
    'ExprFilterInputProps',
    ts.robject({
      where: ts.lazy(() => expressibleStringSchema),
    }),
  ),
);

export type ExprFilterInput = OperableExpressionInput<ExprFilterInputProps>;

const exprFilterInputSchema = ts.exact<ExprFilterInput>()(
  blocksDocument.def('ExprFilterInput', operableExpressionInputSchema(exprFilterInputPropsSchema)),
);

export type ExprFilter = {
  '@expr/filter': ExprFilterInput;
};

export const exprFilterSchema = ts.exact<ExprFilter>()(
  blocksDocument.def(
    'ExprFilter',
    ts.robject({
      '@expr/filter': exprFilterInputSchema,
    }),
  ),
);

export type ExprFilterOperator = {
  '@expr/filter': ExprFilterInputProps | ExprFilterInput;
};

export const exprFilterOperatorSchema = ts.exact<ExprFilterOperator>()(
  blocksDocument.def(
    'ExprFilterOperator',
    ts.robject({
      '@expr/filter': operatorInputSchema(exprFilterInputPropsSchema, exprFilterInputSchema),
    }),
  ),
);
