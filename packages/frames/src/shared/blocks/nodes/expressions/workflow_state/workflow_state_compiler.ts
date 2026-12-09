import { defer, first, of, switchMap, type Observable } from 'rxjs';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import {
  WORKFLOW_STATE_TYPE,
  workflowStateKey,
  type ExprWorkflowStateInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/workflow_state/workflow_state_schema.ts';
import {
  WorkflowRunContext,
  type WorkflowRunContextValue,
} from '../../../../workflows/runtime/run_context.ts';
import { decodeStepValue } from '../../../../workflows/runtime/step_value_codec.ts';
import { WorkflowExpressionOutsideRunError } from '../../../../workflows/runtime/workflow_runtime_errors.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { WorkflowStateKeyError } from './workflow_state_errors.ts';

/**
 * `@expr/workflow_state` reads a state key from the run-start snapshot.
 * Staged writes do not affect reads during the current run. If the snapshot
 * has no value for the key, the expression evaluates `defaults`.
 */
class WorkflowStateExpression extends ExpressionInstance<ExprWorkflowStateInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly defaults: ExpressionSlot<unknown>;
  private input: ExprWorkflowStateInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.defaults = new ExpressionSlot<unknown>(env);
  }

  next(input: ExprWorkflowStateInput): void {
    if (input === this.input) {
      return;
    }
    const context = this.env.context;
    const run$: Observable<WorkflowRunContextValue | undefined> = context.has(WorkflowRunContext)
      ? defer(() => context.value$(WorkflowRunContext))
      : of(undefined);
    this.output$.next(
      run$.pipe(
        first(),
        switchMap((run) => {
          if (!run) {
            throw new WorkflowExpressionOutsideRunError(WORKFLOW_STATE_TYPE);
          }
          const key = workflowStateKey(input);
          // Own keys only: the state map is decoded JSON, so an author key such
          // as `constructor` would otherwise resolve through the prototype.
          const stored =
            run.state !== null && Object.hasOwn(run.state, key) ? run.state[key] : undefined;
          if (stored !== undefined) {
            return of(decodeStepValue(stored));
          }
          const defaults = typeof input === 'string' ? undefined : input.defaults;
          if (defaults === undefined) {
            throw new WorkflowStateKeyError(key);
          }
          if (!isExpression(defaults)) {
            return of(defaults);
          }
          this.defaults.set(defaults);
          return this.defaults.output$;
        }),
        abortableShareReplay(),
      ),
    );
    this.input = input;
  }

  dispose(): void {
    this.defaults.dispose();
    this.output$.complete();
  }
}

export default WorkflowStateExpression;
