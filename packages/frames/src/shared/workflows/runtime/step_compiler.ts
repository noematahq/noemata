import { first, type Observable } from 'rxjs';
import type { WorkflowBranches } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { PreviewStop } from '../../effects/preview_stop.ts';
import type { ContextKeyLike } from '../../blocks/runtime/context/context_key.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import { ScopeOverlay } from '../../blocks/runtime/context/scope_overlay.ts';
import { BlockSuspendSignal } from '../../blocks/runtime/engine_errors.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import {
  constantSource,
  type SourceInput,
} from '../../blocks/runtime/expressions/expression_source.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import type { TriggerContextValue } from '../../effects/trigger_context.ts';
import { TriggerContext } from '../../effects/trigger_context.ts';
import { KeyedSlots } from '../../blocks/util/keyed_slots.ts';
import type { ViewInstanceNode } from '../../view/model/view_instance_node.ts';
import { workflowHashOf } from '../workflow_instance_hash.ts';
import { runBranches } from './run_branches.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from './run_context.ts';
import type { StagedStateWrite, StepStagingValue } from './step_staging_context.ts';
import { StepStagingContext } from './step_staging_context.ts';
import {
  decodeStepValue,
  encodeStagedStepValue,
  encodeStepValue,
  settledStepValue,
} from './step_value_codec.ts';
import {
  tagWorkflowStepFailure,
  WorkflowExpressionOutsideRunError,
} from './workflow_runtime_errors.ts';

/**
 * The executor's internal checkpoint node — never authorable (absent from the
 * `Expression` union and every schema); the executor wraps each steps entry in
 * one when it folds the run's expression. Registered only by
 * `createWorkflowRegistries`.
 */
export const WORKFLOW_STEP_TYPE = '@expr/step';

export interface WorkflowStepNodeInput {
  index: number;
  /** The step's expression — the initial input at 0, an operator invocation over the previous step node otherwise. */
  run: Expression;
  branches?: WorkflowBranches;
}

/** Build a step node; the cast is confined here because the type is internal. */
export function workflowStepNode(
  index: number,
  run: Expression,
  branches?: WorkflowBranches,
): Expression {
  return { [WORKFLOW_STEP_TYPE]: { index, run, branches } } as unknown as Expression;
}

/**
 * Memoize each step's encoded result for the current execution. The callback
 * completes before the next step evaluates; scheduled runs retain these values
 * in memory. Re-evaluating the reactive graph reuses the same output and does
 * not repeat effects.
 */
class StepExpression extends ExpressionInstance<WorkflowStepNodeInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly children: KeyedSlots;
  private readonly stages: Stages;
  private input: WorkflowStepNodeInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.children = new KeyedSlots(env);
    this.stages = new Stages(env);
  }

  next(input: WorkflowStepNodeInput): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    this.output$.next(
      this.stages.switchMap(
        [optionalContextValue$(WorkflowRunContext, this.env.context)],
        (run) => this.execute(input, run),
        {
          guard: first(),
          catchError: (error) => {
            // Suspension is control flow, never a failure: a lazily-loading
            // compiler or a deferred context read throws BlockSuspendSignal and
            // retries when its promise resolves — tag only real errors.
            throw BlockSuspendSignal.is(error) || PreviewStop.is(error)
              ? error
              : tagWorkflowStepFailure(error, input.index);
          },
          // Deliberately NOT `replay`: a suspension retry unsubscribes and
          // resubscribes, and an abort-on-zero-subscribers share would restart
          // the step — re-running its effect. `retain` keeps the one execution
          // alive across the retry; `dispose` bounds its lifetime.
          share: 'retain',
        },
      ),
    );
  }

  dispose(): void {
    this.children.dispose();
    this.stages.dispose();
    this.output$.complete();
  }

  private execute(
    input: WorkflowStepNodeInput,
    run: WorkflowRunContextValue | undefined,
  ): SourceInput<unknown> {
    if (!run) {
      throw new WorkflowExpressionOutsideRunError(WORKFLOW_STEP_TYPE);
    }
    const cached = run.store.get(input.index);
    if (cached !== undefined) {
      return constantSource(decodeStepValue(cached));
    }
    // The step's staging buffer: `@expr/set_step_state` stages within the
    // subtree while the value computes, and a non-empty buffer turns this
    // checkpoint into the dual `{ entries, value }` form. A memoized result
    // returns above, so replayed steps never re-stage.
    const staged: Record<string, StagedStateWrite> = {};
    const { workflow } = run.instance;
    const trigger: TriggerContextValue = {
      ...run.services,
      secretDefinitions: workflow.secrets,
      connectors: workflow.connectors,
      runId: run.runId,
      stepIndex: input.index,
      workflowRef: workflow.ref,
      workflowTitle: workflow.definition.title,
      intervalMs: run.intervalMs,
      workflowHash: workflowHashOf(run.instance),
      workflowFrame: workflowFrameOf(run.instance.view),
      idempotencyKey: `${run.runId}/${input.index}`,
      signal: run.signal,
    };
    const triggerOverlay = new Map<ContextKeyLike, Observable<unknown>>([
      [TriggerContext, constantSource<TriggerContextValue>(trigger)],
      [
        StepStagingContext,
        constantSource<StepStagingValue>({
          stage: (writes) => {
            Object.assign(staged, writes);
          },
        }),
      ],
    ]);
    // Layer the trigger overlay over the received context: a scope step
    // (`@expr/step_scope`) between this node and the root publishes through
    // it.
    const childEnv = this.env.withContext(new ScopeOverlay(this.env.context, triggerOverlay));
    const stages = this.stages;
    const branched$ = stages.switchMap(
      [this.children.evaluate(`step:${input.index}`, input.run, childEnv)],
      (value) =>
        runBranches(
          stages,
          input.branches ?? {},
          value,
          { '@expr/literal': value },
          this.children,
          childEnv,
          trigger,
        ),
      { guard: first() },
    );
    return stages.switchMap([branched$], async (value) => {
      // The buffer is read when the step's value settles: a stage must
      // happen synchronously on the value path (as `alertStateStaging`
      // does) — an entry staged later would miss this checkpoint silently.
      const bare = encodeStepValue(value);
      const encoded = Object.keys(staged).length === 0 ? bare : encodeStagedStepValue(staged, bare);
      await run.store.persist(input.index, encoded);
      return settledStepValue(value, encoded);
    });
  }
}

export default StepExpression;

/** The frame ID and route of the host route of `view`, or `null` for a run without a host. */
function workflowFrameOf(view: ViewInstanceNode): { frameId: string; routeId: string } | null {
  const { route } = view;
  return route === null
    ? null
    : { frameId: route.fileFrame.frameId, routeId: route.fileFrame.routeId };
}
