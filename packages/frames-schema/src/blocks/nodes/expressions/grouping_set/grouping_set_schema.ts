import { ts } from '@noemata/tinyschema';
import type { QueryColumnIdentifierText } from '@noemata/sql/query_fragment.ts';
import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema } from '../index.ts';
import type { ExpressionStructuredQueryOperator } from '../query/expression_structured_query.ts';
import { expressionStructuredQueryOperatorSchema } from '../query/expression_structured_query.ts';

/**
 * The set to read: a key of the map form, or a zero-based index of the
 * positional form. Compared as text against the projected label.
 */
type GroupingSetName = string | number;

const groupingSetNameSchema = ts.exact<GroupingSetName>()(
  blocksDocument.def('GroupingSetName', ts.oneOf([ts.string(), ts.number()])),
);

/** The options `@expr/grouping_set` adds to a query body. */
type GroupingSetOptions = {
  set: GroupingSetName;
  /** The column holding the projected `{ "grouping": {} }` label. Defaults to `grouping`. */
  grouping?: QueryColumnIdentifierText;
};

const groupingSetOptionsSchema = ts.exact<GroupingSetOptions>()(
  blocksDocument.def(
    'GroupingSetOptions',
    ts.object(
      { set: groupingSetNameSchema, grouping: queryColumnIdentifierTextSchema },
      { required: ['set'] },
    ),
  ),
);

/**
 * A structured query body without `from` (`select`, `where`, `group_by`,
 * `order_by`, `limit`, `with`, a join), plus `set` and `grouping`. The query
 * body is passed to `@expr/query` unchanged.
 */
export type ExprGroupingSetProps = ExpressionStructuredQueryOperator & GroupingSetOptions;

const exprGroupingSetPropsSchema = ts.exact<ExprGroupingSetProps>()(
  blocksDocument.def(
    'ExprGroupingSetProps',
    ts.allOf([ts.lazy(() => expressionStructuredQueryOperatorSchema), groupingSetOptionsSchema], {
      unevaluatedProperties: false,
    }),
  ),
);

/**
 * `[from, props]` or `{ from, ...props }`, as for the other operable
 * expressions. `from` is an expression that yields the grouping-sets result,
 * such as `{ "@expr/get": "runs" }`.
 */
export type ExprGroupingSetInput = OperableExpressionInput<ExprGroupingSetProps>;

const exprGroupingSetInputSchema = ts.exact<ExprGroupingSetInput>()(
  blocksDocument.def(
    'ExprGroupingSetInput',
    ts.oneOf([
      ts.tuple([ts.lazy(() => expressionSchema), exprGroupingSetPropsSchema]),
      ts.allOf(
        [
          ts.object({ from: ts.lazy(() => expressionSchema) }, { required: ['from'] }),
          ts.lazy(() => expressionStructuredQueryOperatorSchema),
          groupingSetOptionsSchema,
        ],
        { unevaluatedProperties: false },
      ),
    ]),
  ),
);

export type ExprGroupingSet = {
  '@expr/grouping_set': ExprGroupingSetInput;
};

export const exprGroupingSetSchema = ts.exact<ExprGroupingSet>()(
  blocksDocument.def(
    'ExprGroupingSet',
    ts.robject({
      '@expr/grouping_set': exprGroupingSetInputSchema,
    }),
  ),
);

export type ExprGroupingSetOperator = {
  '@expr/grouping_set': ExprGroupingSetProps | ExprGroupingSetInput;
};

export const exprGroupingSetOperatorSchema = ts.exact<ExprGroupingSetOperator>()(
  blocksDocument.def(
    'ExprGroupingSetOperator',
    ts.robject({
      '@expr/grouping_set': operatorInputSchema(
        exprGroupingSetPropsSchema,
        exprGroupingSetInputSchema,
      ),
    }),
  ),
);
