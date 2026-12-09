import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expression, ExpressionOperator } from '../index.ts';
import { expressionOperatorSchema, expressionSchema } from '../index.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';

/** Operators applied sequentially; an empty list returns the selected source. */
export interface PipelineProps {
  steps: ExpressionOperator[];
}

const pipelinePropsSchema = ts.exact<PipelineProps>()(
  blocksDocument.def(
    'PipelineProps',
    ts.robject({
      steps: ts.array(ts.lazy(() => expressionOperatorSchema)),
    }),
  ),
);

/** A pipeline has an explicit head, followed by zero or more operators. */
export type ExprPipelineInput =
  [Expression, ...ExpressionOperator[]] | OperableExpressionInput<PipelineProps>;

const exprPipelineInputSchema: Schema<ExprPipelineInput> = blocksDocument.def(
  'ExprPipelineInput',
  ts.oneOf([
    ts.defaults(
      {
        type: 'array',
        items: ts.lazy(() => expressionOperatorSchema),
        prefixItems: [ts.lazy(() => expressionSchema)],
        minItems: 1,
      },
      ts.any<[Expression, ...ExpressionOperator[]]>(),
    ),
    operableExpressionInputSchema(pipelinePropsSchema),
  ]),
);

export type ExprPipeline = { '@expr/pipeline': ExprPipelineInput };
export const exprPipelineSchema = ts.exact<ExprPipeline>()(
  blocksDocument.def('ExprPipeline', ts.robject({ '@expr/pipeline': exprPipelineInputSchema })),
);

/** Pipeline operators inherit their source unless a standalone form selects one. */
export type ExprPipelineOperator = { '@expr/pipeline': PipelineProps | ExprPipelineInput };
export const exprPipelineOperatorSchema = ts.exact<ExprPipelineOperator>()(
  blocksDocument.def(
    'ExprPipelineOperator',
    ts.robject({
      '@expr/pipeline': operatorInputSchema(pipelinePropsSchema, exprPipelineInputSchema),
    }),
  ),
);
