import { ts } from '@noemata/tinyschema';
import type { QueryColumnIdentifierText } from '@noemata/sql/query_fragment.ts';
import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * `@expr/nest` — group a table by key column(s) and fold each group's
 * remaining rows into a sub-table-valued column (tidyr `nest`; the inverse
 * of `@expr/unnest`). The result has one row per distinct key tuple: the
 * key column(s) plus `into`, whose cells read as that group's rows — a
 * typed sub-table (the `table` codec). Joined onto a table's rows (e.g.
 * via a `@block/table` `defer` entry's `on`), the nested cell reaches each
 * row's context as a consumable sub-table — the mechanism behind per-row
 * spark plots.
 */
type ExprNestInputProps = {
  /** Key column(s) to group by. */
  by: QueryColumnIdentifierText | QueryColumnIdentifierText[];
  /** Name of the sub-table column. */
  into: QueryColumnIdentifierText;
};

const exprNestInputPropsSchema = ts.exact<ExprNestInputProps>()(
  blocksDocument.def(
    'ExprNestInputProps',
    ts.object(
      {
        by: ts.oneOf([
          queryColumnIdentifierTextSchema,
          ts.array(queryColumnIdentifierTextSchema, { minItems: 1 }),
        ]),
        into: queryColumnIdentifierTextSchema,
      },
      { required: ['by', 'into'] },
    ),
  ),
);

export type ExprNestInput = OperableExpressionInput<ExprNestInputProps>;

const exprNestInputSchema = ts.exact<ExprNestInput>()(
  blocksDocument.def('ExprNestInput', operableExpressionInputSchema(exprNestInputPropsSchema)),
);

export type ExprNest = {
  '@expr/nest': ExprNestInput;
};

export const exprNestSchema = ts.exact<ExprNest>()(
  blocksDocument.def(
    'ExprNest',
    ts.robject({
      '@expr/nest': exprNestInputSchema,
    }),
  ),
);

export type ExprNestOperator = {
  '@expr/nest': ExprNestInputProps | ExprNestInput;
};

export const exprNestOperatorSchema = ts.exact<ExprNestOperator>()(
  blocksDocument.def(
    'ExprNestOperator',
    ts.robject({
      '@expr/nest': operatorInputSchema(exprNestInputPropsSchema, exprNestInputSchema),
    }),
  ),
);
