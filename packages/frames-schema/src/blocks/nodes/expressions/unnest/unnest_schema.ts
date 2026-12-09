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
 * TODO: support a scalar operator form whose argument is polymorphic — a bare
 * column reference or a CEL expression — so a pipeline can read
 * `{ "@expr/unnest": "json(Content)" }` instead of the `{ column }` object
 * (and drop a preceding `@expr/map` + `@expr/json_parse`). See `@block/session`
 * frames, which currently json-parse then unnest in two steps.
 */
type ExprUnnestInputProps = {
  column: QueryColumnIdentifierText;
};

const exprUnnestInputPropsSchema = ts.exact<ExprUnnestInputProps>()(
  blocksDocument.def(
    'ExprUnnestInputProps',
    ts.object(
      {
        column: queryColumnIdentifierTextSchema,
      },
      { required: ['column'] },
    ),
  ),
);

export type ExprUnnestInput = OperableExpressionInput<ExprUnnestInputProps>;

const exprUnnestInputSchema = ts.exact<ExprUnnestInput>()(
  blocksDocument.def('ExprUnnestInput', operableExpressionInputSchema(exprUnnestInputPropsSchema)),
);

export type ExprUnnest = {
  '@expr/unnest': ExprUnnestInput;
};

export const exprUnnestSchema = ts.exact<ExprUnnest>()(
  blocksDocument.def(
    'ExprUnnest',
    ts.robject({
      '@expr/unnest': exprUnnestInputSchema,
    }),
  ),
);

export type ExprUnnestOperator = {
  '@expr/unnest': ExprUnnestInputProps | ExprUnnestInput;
};

export const exprUnnestOperatorSchema = ts.exact<ExprUnnestOperator>()(
  blocksDocument.def(
    'ExprUnnestOperator',
    ts.robject({
      '@expr/unnest': operatorInputSchema(exprUnnestInputPropsSchema, exprUnnestInputSchema),
    }),
  ),
);
