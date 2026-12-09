import {
  catchError,
  concatMap,
  first,
  of,
  shareReplay,
  switchMap,
  throwError,
  type Observable,
} from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { PreviewStop } from '../../effects/preview_stop.ts';
import { BlockSuspendSignal } from '../../blocks/runtime/engine_errors.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from './run_context.ts';
import { decodeStepValue, encodeStepValue, settledStepValue } from './step_value_codec.ts';
import {
  tagWorkflowStepFailure,
  WorkflowCheckpointMismatchError,
  WorkflowExpressionOutsideRunError,
} from './workflow_runtime_errors.ts';

/**
 * The executor's internal state-write node — the workflow fold's rewrite of a
 * `{ "@expr/set_workflow_state": "key" }` step. Never authorable; registered only
 * by `createWorkflowRegistries`.
 */
export const WORKFLOW_STEP_STATE_TYPE = '@expr/step_state';

export interface WorkflowStepStateNodeInput {
  index: number;
  /** The state key the incoming value is staged under. */
  key: string;
  /** The previous step node: the value written, and the value passed through. */
  from: Expression;
}

/** Build a state-write node; the cast is confined here (internal type). */
export function workflowStepStateNode(index: number, key: string, from: Expression): Expression {
  return {
    [WORKFLOW_STEP_STATE_TYPE]: { index, key, from },
  } as unknown as Expression;
}

/**
 * `@expr/step_state`: the same durable-memoization contract as
 * `@expr/step`, for a step whose checkpoint carries a state write. The
 * incoming value encodes into an `{ entries: { key: value } }` checkpoint —
 * the shape `exportedRunState` merges, so
 * last-write-wins falls out of checkpoint order — and the node emits the
 * decoded value onward: a write is a tap, and resumed and straight-through
 * runs see the identical decoded input either way. No `TriggerContext` of its
 * own: nothing effectful runs at this node, and `from` (a step node) seeds
 * its own.
 */
class StepStateExpression extends ExpressionInstance<WorkflowStepStateNodeInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot;
  private input: WorkflowStepStateNodeInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
  }

  next(input: WorkflowStepStateNodeInput): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    this.output$.next(
      optionalContextValue$(WorkflowRunContext, this.env.context).pipe(
        first(),
        switchMap((run) => this.execute(input, run)),
        catchError((error) =>
          // Suspension is control flow, never a failure — see `step_compiler.ts`.
          throwError(() =>
            BlockSuspendSignal.is(error) || PreviewStop.is(error)
              ? error
              : tagWorkflowStepFailure(error, input.index),
          ),
        ),
        // Same share contract as `@expr/step`: a suspension retry re-attaches
        // to the one in-flight execution; `dispose` bounds it.
        shareReplay({ bufferSize: 1, refCount: false }),
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.output$.complete();
  }

  private execute(
    input: WorkflowStepStateNodeInput,
    run: WorkflowRunContextValue | undefined,
  ): Observable<unknown> {
    if (!run) {
      throw new WorkflowExpressionOutsideRunError(WORKFLOW_STEP_STATE_TYPE);
    }
    const cached = run.store.get(input.index);
    if (cached !== undefined) {
      if (!('entries' in cached) || !Object.hasOwn(cached.entries, input.key)) {
        throw new WorkflowCheckpointMismatchError(
          input.index,
          `expected a state write for key "${input.key}"`,
        );
      }
      return of(decodeStepValue(cached.entries[input.key]));
    }
    this.from.set(input.from);
    return this.from.output$.pipe(
      first(),
      concatMap(async (value) => {
        const encoded = encodeStepValue(value);
        await run.store.persist(input.index, { entries: { [input.key]: encoded } });
        return settledStepValue(value, encoded);
      }),
    );
  }
}

export default StepStateExpression;
