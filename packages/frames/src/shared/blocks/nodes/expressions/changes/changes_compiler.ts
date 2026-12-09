import { combineLatest, defer, distinctUntilChanged, map, Observable, of, switchMap } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  ChangesSeasonality,
  ExprChangesInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/changes/changes_schema.ts';
import {
  CHANGE_KINDS,
  isChangeKind,
  type ChangeKind,
} from '@noemata/frames-schema/blocks/nodes/expressions/changes/change_kind.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { WorkflowRunContext } from '../../../../workflows/runtime/run_context.ts';
import { runBoundInMemoryPlan } from '../../../../db/in_memory_executor.ts';
import { optionalContextValue$ } from '../../../runtime/context/optional_context_value.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { TimerangeContext } from '../../../runtime/timerange_context.ts';
import {
  consumerNodeContext,
  executionTracking$,
  trackExecution,
} from '../query/track_execution.ts';
import { resolvedNumberOption, SeriesSource } from '../series_source.ts';
import { ChangesPlan, type ChangesOptions } from './changes.ts';

const EXPRESSION = '@expr/changes';

/**
 * `@expr/changes` marks a change provisional when later buckets could change
 * its classification. In a frame, the expression compares the buckets with
 * the current time. In a workflow run, it compares them with the occurrence
 * window's end, so resumed and replayed occurrences classify the same changes
 * as on-time runs.
 */
class ChangesExpression extends ExpressionInstance<ExprChangesInput, Table> {
  readonly output$: Observable<Table>;
  private readonly series: SeriesSource;
  private readonly stages: Stages;
  /** Keeps the plan across source emissions while the `changes` operation is unchanged. */
  private readonly plans = new ChangesPlan();
  private input: ExprChangesInput | null = null;
  /** The output names of the annotation columns, read for each source emission. */
  private as: ChangesOptions['as'] = undefined;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.series = new SeriesSource(env, EXPRESSION);
    this.stages = new Stages(env);
    const context = env.context;
    const run$ = optionalContextValue$(WorkflowRunContext, context);
    const timerange$ = optionalContextValue$(TimerangeContext, context);
    const engine$ = optionalContextValue$(FrameRuntimeContext, context).pipe(
      map((runtime) => runtime?.engine),
      distinctUntilChanged(),
    );
    const tracking$ = executionTracking$(context, this.stages);
    const source$ = this.series.output$;
    // A changed `as` comes with changed props, which re-emit the source.
    const changes$ = new Observable<Table>((subscriber) => {
      const node = consumerNodeContext(env.telemetry);
      return combineLatest([source$, run$, timerange$, engine$, tracking$])
        .pipe(
          switchMap(([{ table, value, along, by, options }, run, timerange, engine, tracking]) => {
            const { plan, tables, parameters, annotate } = this.plans.plan(table, {
              value,
              along,
              by,
              as: this.as,
              ...(run !== undefined && timerange !== undefined && { now: timerange.end }),
              kinds: resolvedKinds(options.kinds),
              minMagnitude: resolvedNumberOption(
                options.min_magnitude,
                'min_magnitude',
                EXPRESSION,
              ),
              maxChanges: resolvedNumberOption(options.max_changes, 'max_changes', EXPRESSION),
              minSegmentSize: resolvedNumberOption(
                options.min_segment_size,
                'min_segment_size',
                EXPRESSION,
              ),
              seasonality: resolvedSeasonality(options.seasonality),
            });
            // A render without a frame runtime, such as a notebook, has no
            // engine, so the plan runs on this thread.
            const result$ =
              engine === undefined
                ? defer(() => of(runBoundInMemoryPlan(plan, tables, parameters)))
                : engine.executeInMemory(plan, tables, { parameters });
            return trackExecution(env.executions, result$, { tracking, node, project: annotate });
          }),
        )
        .subscribe(subscriber);
    });
    this.output$ = changes$.pipe(abortableShareReplay());
  }

  next(input: ExprChangesInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    this.as = props.as;
    this.series.set(from, props);
    this.input = input;
  }

  dispose(): void {
    this.series.dispose();
    this.stages.dispose();
  }
}

function resolvedKinds(value: unknown): ChangeKind[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every(isChangeKind)) {
    throw new Error(
      `${EXPRESSION}: \`kinds\` must resolve to an array of ${CHANGE_KINDS.join(' | ')}`,
    );
  }
  return value;
}

function resolvedSeasonality(value: unknown): ChangesSeasonality | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === 'auto' || value === 'none') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 2) {
    return value;
  }
  throw new Error(`${EXPRESSION}: \`seasonality\` must resolve to 'auto', 'none', or a period ≥ 2`);
}

export default ChangesExpression;
