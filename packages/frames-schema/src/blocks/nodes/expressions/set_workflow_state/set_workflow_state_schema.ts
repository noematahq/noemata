import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';
import { workflowStateKeySchema } from '../workflow_state/workflow_state_schema.ts';

/** The state key to write, with an optional override for the incoming value. */
export type SetWorkflowStateInput = string | { key: string; from?: Expression };
export type ExprSetWorkflowStateOperator = { '@expr/set_workflow_state': SetWorkflowStateInput };
export const SET_WORKFLOW_STATE_TYPE = '@expr/set_workflow_state';
export const exprSetWorkflowStateOperatorSchema = ts.exact<ExprSetWorkflowStateOperator>()(
  blocksDocument.def(
    'ExprSetWorkflowStateOperator',
    ts.robject({
      '@expr/set_workflow_state': ts.oneOf([
        workflowStateKeySchema,
        ts.object(
          { key: workflowStateKeySchema, from: ts.lazy(() => expressionSchema) },
          { required: ['key'], additionalProperties: false },
        ),
      ]),
    }),
  ),
);

/** Identify a checkpointed write intercepted by the workflow's top-level step fold. */
export function isSetWorkflowStateStep(step: unknown): step is ExprSetWorkflowStateOperator {
  return (
    typeof step === 'object' &&
    step !== null &&
    SET_WORKFLOW_STATE_TYPE in step &&
    Object.keys(step).length === 1
  );
}
