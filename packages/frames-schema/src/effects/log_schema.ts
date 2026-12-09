import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { workflowsDocument } from '../schema_documents.ts';
import { effectInputSchema, effectOperatorInputSchema, type EffectInput } from './effect_input.ts';

/**
 * Props for the `@expr/log` effect: record the step input to the run's log
 * sink. The simplest effect — it exists so pipelines have an observable side
 * effect from day one; richer effects (webhooks, event emission) follow.
 */
export interface ExprLogProps {
  /** Log message; supports expressions over the step input. Defaults to none. */
  message?: ExpressibleString;
  /** Severity; defaults to `info`. */
  level?: 'debug' | 'info' | 'warn' | 'error';
}

// Annotated rather than ts.exact — the optional Expressible message doesn't
// infer exactly; the templates maps set the precedent.
const exprLogPropsSchema: Definition<ExprLogProps> = workflowsDocument.def(
  'ExprLogProps',
  ts.object({
    message: ts.lazy(() => expressibleStringSchema),
    level: ts.string(['debug', 'info', 'warn', 'error']),
  }),
);

export type ExprLogOperator = {
  '@expr/log': ExprLogProps | EffectInput<ExprLogProps>;
};

export const exprLogOperatorSchema = ts.exact<ExprLogOperator>()(
  workflowsDocument.def(
    'ExprLogOperator',
    ts.robject(
      {
        '@expr/log': effectOperatorInputSchema(exprLogPropsSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

export type ExprLog = { '@expr/log': EffectInput<ExprLogProps> };
export const exprLogSchema = ts.exact<ExprLog>()(
  workflowsDocument.def(
    'ExprLog',
    ts.robject(
      { '@expr/log': effectInputSchema(exprLogPropsSchema) },
      { additionalProperties: false },
    ),
  ),
);
