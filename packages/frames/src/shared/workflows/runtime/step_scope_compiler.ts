import { first } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';

/** Internal scope node that evaluates the preceding value before building the next scope. */
export const WORKFLOW_STEP_SCOPE_TYPE = '@expr/step_scope';

export interface WorkflowStepScopeNodeInput {
  /** Null before the first workflow step. */
  from: Expression | null;
  build: (from: Expression) => Expression;
}

/** Build a scope from the evaluated source; the callback receives a literal expression. */
export function workflowStepScopeNode(
  from: Expression | null,
  build: (from: Expression) => Expression,
): Expression {
  return {
    [WORKFLOW_STEP_SCOPE_TYPE]: { from, build },
  } as unknown as Expression;
}

const NULL$ = constantSource(null);

/** Evaluates the preceding value, then the scope built over it as a literal. */
class StepScopeExpression extends ExpressionInstance<WorkflowStepScopeNodeInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  /** The preceding value; `null` while the scope has none. */
  private from: ExpressionSlot | null = null;
  private readonly scope: ExpressionSlot;
  private readonly stages: Stages;
  private input: WorkflowStepScopeNodeInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.scope = new ExpressionSlot(env);
    this.stages = new Stages(env);
  }

  next(input: WorkflowStepScopeNodeInput): void {
    if (input === this.input) {
      return;
    }
    let from: ExpressionSlot | typeof NULL$ = NULL$;
    if (input.from !== null) {
      from = this.from ??= new ExpressionSlot(this.env);
      from.set(input.from);
    }
    this.input = input;
    this.output$.next(
      this.stages.switchMap(
        [from],
        (value) => {
          this.scope.set(input.build({ '@expr/literal': value }));
          return this.scope;
        },
        // Suspension retries share completed work until the instance is disposed.
        { guard: first(), share: 'retain' },
      ),
    );
  }

  dispose(): void {
    this.from?.dispose();
    this.scope.dispose();
    this.stages.dispose();
    this.output$.complete();
  }
}

export default StepScopeExpression;
