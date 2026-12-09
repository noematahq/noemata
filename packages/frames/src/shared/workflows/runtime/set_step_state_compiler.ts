import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { StepStagingContext, type StagedStateWrite } from './step_staging_context.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from './run_context.ts';
import { WorkflowExpressionOutsideRunError } from './workflow_runtime_errors.ts';

/**
 * The staging operator behind the dual `{ entries, value }` checkpoint:
 * entries derived from the incoming value are merged into the enclosing
 * step's staging buffer ({@link StepStagingContext}), and a chosen value
 * flows on. Where an authored `@expr/set_workflow_state` write step stages the
 * *whole* incoming value under one key and must be a top-level step, this
 * operator composes mid-pipeline — which is what a node computing state
 * beside its output (`@expr/alert`) needs inside one checkpointed step.
 *
 * The staged values themselves are plain (a `Table` entry rides as Arrow
 * IPC through the codec); no special value type travels the pipeline.
 * Internal and programmatic-only, like `@expr/_fn`: the selectors are
 * callbacks, so the node cannot be serialized. Registered only by
 * `createWorkflowRegistries`.
 */
export const SET_STEP_STATE_TYPE = '@expr/set_step_state';

export interface SetStepStateProps {
  /** The run-state writes to stage, derived from the incoming value. */
  state: (value: unknown, run: WorkflowRunContextValue) => Record<string, StagedStateWrite>;
  /** The value that flows on; the incoming value when omitted. */
  output?: (value: unknown) => unknown;
}

class SetStepStateExpression extends ExpressionInstance<
  OperableExpressionInput<SetStepStateProps>,
  unknown
> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot;
  private readonly stages: Stages;
  private input: OperableExpressionInput<SetStepStateProps> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    this.stages = new Stages(env);
  }

  next(input: OperableExpressionInput<SetStepStateProps>): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput<SetStepStateProps>(input);
    this.from.set(from);
    this.input = input;
    const context = this.env.context;
    this.output$.next(
      this.stages.map(
        [
          this.from,
          optionalContextValue$(StepStagingContext, context),
          optionalContextValue$(WorkflowRunContext, context),
        ],
        (value, staging, run) => {
          if (staging === undefined || run === undefined) {
            throw new WorkflowExpressionOutsideRunError(SET_STEP_STATE_TYPE);
          }
          staging.stage(props.state(value, run));
          return props.output === undefined ? value : props.output(value);
        },
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.stages.dispose();
    this.output$.complete();
  }
}

export default SetStepStateExpression;
