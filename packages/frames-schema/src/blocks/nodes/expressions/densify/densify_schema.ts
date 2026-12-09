import { ts } from '@noemata/tinyschema';
import type { QueryColumnIdentifierText } from '@noemata/sql/query_fragment.ts';
import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

export type DensifyFillValue = 0 | null;

export const densifyFillValueSchema = ts.exact<DensifyFillValue>()(
  ts.oneOf([ts.number(0), ts.null()], {
    description:
      'The value a cell nothing was measured in takes: 0, or null to leave it undrawn. ' +
      'A value the query returned is kept as it is, a NULL included.',
  }),
);

type ExprDensifyInputProps = {
  /** The axis to complete: a bucket column takes the query's own grid. */
  along: QueryColumnIdentifierText;
  /** Series columns, each of which gets every `along` value. Omit for one series. */
  by?: QueryColumnIdentifierText[];
  /** The value a filled cell takes. Defaults to `null` — the cell was not measured. */
  fill?: DensifyFillValue;
};

const exprDensifyInputPropsSchema = ts.exact<ExprDensifyInputProps>()(
  blocksDocument.def(
    'ExprDensifyInputProps',
    ts.object(
      {
        along: queryColumnIdentifierTextSchema,
        by: ts.array(queryColumnIdentifierTextSchema),
        fill: densifyFillValueSchema,
      },
      { required: ['along'] },
    ),
  ),
);

export type ExprDensifyInput = OperableExpressionInput<ExprDensifyInputProps>;

const exprDensifyInputSchema = ts.exact<ExprDensifyInput>()(
  blocksDocument.def(
    'ExprDensifyInput',
    operableExpressionInputSchema(exprDensifyInputPropsSchema),
  ),
);

export type ExprDensify = {
  '@expr/densify': ExprDensifyInput;
};

export const exprDensifySchema = ts.exact<ExprDensify>()(
  blocksDocument.def(
    'ExprDensify',
    ts.robject({
      '@expr/densify': exprDensifyInputSchema,
    }),
  ),
);

export type ExprDensifyOperator = {
  '@expr/densify': ExprDensifyInputProps | ExprDensifyInput;
};

export const exprDensifyOperatorSchema = ts.exact<ExprDensifyOperator>()(
  blocksDocument.def(
    'ExprDensifyOperator',
    ts.robject({
      '@expr/densify': operatorInputSchema(exprDensifyInputPropsSchema, exprDensifyInputSchema),
    }),
  ),
);
