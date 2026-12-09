import type { Observable } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Table } from '@noemata/table/table.ts';
import { DETECT_TYPE } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { KeyedSlots } from '../../blocks/util/keyed_slots.ts';
import { runBranches } from '../runtime/run_branches.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from '../runtime/run_context.ts';
import { WorkflowExpressionOutsideRunError } from '../runtime/workflow_runtime_errors.ts';
import { FrameRuntimeContext } from '../../blocks/runtime/db_runtime_context.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { TimerangeContext } from '../../blocks/runtime/timerange_context.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { triggerContextValue$ } from '../../effects/trigger_context_value.ts';
import type { TriggerContextValue } from '../../effects/trigger_context.ts';
import { expectTable } from '../../values/lift.ts';
import { emitDetectionGroup } from './emit_detection_group.ts';
import { detectionEmitsOver } from './detection_emit_projection.ts';
import { emitSourceExpression } from './detection_emit_source.ts';
import type { DetectNodeInput } from './detect_node.ts';
import type { DetectionInstanceNode } from './detection_instance_node.ts';
import { detectStepOf } from './workflow_detection_steps.ts';

/**
 * `@expr/detect`, the single checkpointed step a workflow's
 * `execute: { detect }` folds into. The detection compiles down to a
 * pipeline of registered nodes — the variant's evaluation, the machine nodes
 * and their state staging when the variant carries state, connection
 * dispatch, and emits; the enclosing `@expr/step` owns the checkpoint, so a
 * journal hit never re-evaluates and a crash replay re-emits identical event
 * ids.
 *
 * The pipeline comes from the detection instance node of the step on the
 * run's host (`detectStepOf`). A definition whose runtime
 * settings read a value other than a template parameter resolves them with
 * `@expr/resolve`, and each run builds an instance node with them.
 *
 * Authored SQL runs in the variant's evaluation statements; everything
 * generated is in-memory: the emit props fold the variant's record
 * conventions over the evaluated table's *actual* output columns (a `select`
 * alias or an aggregate is only named there) as column reads and computes —
 * so the emits compile after the evaluation table settles, over that table,
 * and add no database query. Each run prepares the emit projections from
 * the table's columns, the observed route, and the workflow ref. Independent
 * emit branches evaluate concurrently.
 * The config checks run before the evaluation: a failed detection evaluates nothing and mutates nothing.
 */
class DetectExpression extends ExpressionInstance<DetectNodeInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly children: KeyedSlots;
  private readonly stages: Stages;
  private input: DetectNodeInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.children = new KeyedSlots(env);
    this.stages = new Stages(env);
  }

  next(input: DetectNodeInput): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    const context = this.env.context;
    const stages = this.stages;
    this.output$.next(
      stages.switchMap(
        [
          triggerContextValue$(DETECT_TYPE, context),
          optionalContextValue$(TimerangeContext, context),
          optionalContextValue$(FrameRuntimeContext, context),
          optionalContextValue$(WorkflowRunContext, context),
        ],
        (trigger, timerange, frameRuntime, run) => {
          if (run === undefined) {
            throw new WorkflowExpressionOutsideRunError(DETECT_TYPE);
          }
          if (frameRuntime === undefined) {
            throw new DetectionConfigError('A detection requires a frame runtime.');
          }
          const step = detectStepOf(input.instance, frameRuntime.engine.queryDialect);
          if (step === null) {
            throw new TypeError(
              'A detect step requires the detection step of its workflow instance.',
            );
          }
          const { runtimeSettings } = step;
          const detection$: Observable<DetectionInstanceNode> =
            runtimeSettings === null
              ? constantSource(step.instance(null))
              : stages.map(
                  [
                    this.children.evaluate(
                      'detect:settings',
                      expr('@expr/resolve', runtimeSettings),
                    ),
                  ],
                  (settings) => step.instance(settings),
                  { guard: oneEmission('@expr/detect: the runtime settings') },
                );
          return stages.switchMap([detection$], (detection) =>
            this.execute(input, detection, trigger, timerange, run),
          );
        },
        {
          // `oneEmission` here and below pins one evaluation per occurrence:
          // a query observable emits whole settled tables (the same contract
          // `@expr/step` checkpoints on), so a second emission is a broken
          // invariant — it fails the run instead of silently re-running or
          // skipping the emit beneath us.
          guard: oneEmission('@expr/detect: the trigger and timerange contexts'),
          // As in `@expr/step`: a suspension retry resubscribes, and an
          // abort-on-zero-subscribers share would re-run the emit beneath us.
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
    input: DetectNodeInput,
    detection: DetectionInstanceNode,
    trigger: TriggerContextValue,
    timerange: Timerange | undefined,
    run: WorkflowRunContextValue,
  ): Observable<Table> {
    if (detection.requiresCollector && !trigger.emit.available) {
      throw new DetectionConfigError(
        'a detection that emits records requires a configured OTLP collector (telemetry.collector.hosts).',
      );
    }
    if (timerange === undefined) {
      throw new DetectionConfigError(
        'a detection evaluates its occurrence window, so it requires a schedule.',
      );
    }
    const expression = detection.stages(run.lookbackLimitMs);
    const stages = this.stages;
    return stages.switchMap(
      [this.children.evaluate(detection.label, expression)],
      (evaluated): Observable<Table> => {
        const table = expectTable(evaluated);
        const emits: Observable<unknown>[] = [];
        const settled = detection.emits;
        if (settled !== null) {
          emits.push(
            emitDetectionGroup(stages, {
              evaluate: (label, expression) => this.children.evaluate(label, expression),
              label: 'detect:emit',
              emits: detectionEmitsOver(settled, table),
              table,
              trigger,
              timerange,
            }),
          );
        }
        if (Object.keys(input.then).length > 0) {
          emits.push(
            runBranches(
              stages,
              input.then,
              table,
              emitSourceExpression(detection.emitSource, table),
              this.children,
              this.env,
              trigger,
            ),
          );
        }
        if (emits.length === 0) {
          return constantSource(table);
        }
        return stages.map<unknown, Table>(emits, () => table);
      },
      { guard: oneEmission('@expr/detect: the evaluation') },
    );
  }
}

export default DetectExpression;
