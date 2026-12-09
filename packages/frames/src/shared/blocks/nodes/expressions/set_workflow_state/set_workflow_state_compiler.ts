import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { workflowStateKey } from '@noemata/frames-schema/blocks/nodes/expressions/workflow_state/workflow_state_schema.ts';
import type { SetWorkflowStateInput } from '@noemata/frames-schema/blocks/nodes/expressions/set_workflow_state/set_workflow_state_schema.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { WorkflowStateWriteOutsideStepError } from '../workflow_state/workflow_state_errors.ts';

/**
 * `@expr/set_workflow_state`: the workflow fold intercepts writes, so `next`
 * throws {@link WorkflowStateWriteOutsideStepError}. Generic expression
 * evaluation cannot checkpoint a write.
 */
class SetWorkflowStateExpression extends ExpressionInstance<
  SetWorkflowStateInput | [Expression, SetWorkflowStateInput],
  never
> {
  readonly output$ = new SwitchedOutput<never>(this.env.owner);

  next(input: SetWorkflowStateInput | [Expression, SetWorkflowStateInput]): void {
    throw new WorkflowStateWriteOutsideStepError(
      workflowStateKey(Array.isArray(input) ? input[1] : input),
    );
  }

  dispose(): void {
    this.output$.complete();
  }
}

export default SetWorkflowStateExpression;
