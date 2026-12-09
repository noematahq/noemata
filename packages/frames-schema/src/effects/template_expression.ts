import { ts, type Schema } from '@noemata/tinyschema';
import { workflowsDocument } from '../schema_documents.ts';
import {
  expressionSchema,
  expressionOperatorSchema,
  type Expression,
  type ExpressionOperator,
} from '../blocks/nodes/expressions/index.ts';
import { effectOperatorSchema, type EffectOperator } from './effect_operator.ts';
import { effectExpressionSchema, type EffectExpression } from './effect_expression.ts';

/** A template body may declare effects; only an invocation host may execute them. */
export type TemplateExpression = Expression | EffectExpression | InvocationPipeline;
export type InvocationStep = ExpressionOperator | EffectOperator | InvocationPipelineOperator;
type InvocationPipelineProps = { steps: InvocationStep[] };
type InvocationPipelineInput =
  | [TemplateExpression, ...InvocationStep[]]
  | [TemplateExpression, InvocationPipelineProps]
  | ({ from: TemplateExpression } & InvocationPipelineProps);
type InvocationPipeline = { '@expr/pipeline': InvocationPipelineInput };
type InvocationPipelineOperator = {
  '@expr/pipeline': InvocationPipelineInput | InvocationPipelineProps;
};

const withoutPipeline = ts.raw({
  not: { type: 'object', properties: {}, required: ['@expr/pipeline'] },
});
const pipelinePropsSchema: Schema<InvocationPipelineProps> = ts.lazy(() =>
  ts.robject({ steps: ts.array(invocationStepSchema) }, { additionalProperties: false }),
);
const pipelineInputSchema: Schema<InvocationPipelineInput> = ts.lazy(() =>
  ts.oneOf([
    ts.defaults(
      {
        type: 'array',
        items: invocationStepSchema,
        prefixItems: [templateExpressionSchema],
        minItems: 1,
      },
      ts.any<[TemplateExpression, ...InvocationStep[]]>(),
    ),
    ts.tuple([templateExpressionSchema, pipelinePropsSchema]),
    ts.robject(
      { from: templateExpressionSchema, steps: ts.array(invocationStepSchema) },
      { additionalProperties: false },
    ),
  ]),
);

export const invocationStepSchema: Schema<InvocationStep> = workflowsDocument.def(
  'InvocationStep',
  ts.lazy(() =>
    ts.oneOf([
      ts.allOf([expressionOperatorSchema, withoutPipeline]),
      effectOperatorSchema,
      ts.robject(
        { '@expr/pipeline': ts.oneOf([pipelinePropsSchema, pipelineInputSchema]) },
        { additionalProperties: false },
      ),
    ]),
  ),
);
export const templateExpressionSchema: Schema<TemplateExpression> = workflowsDocument.def(
  'TemplateExpression',
  ts.lazy(() =>
    ts.oneOf([
      ts.allOf([expressionSchema, withoutPipeline]),
      effectExpressionSchema,
      ts.robject({ '@expr/pipeline': pipelineInputSchema }, { additionalProperties: false }),
    ]),
  ),
);
