import { combineLatest, distinctUntilChanged, map, NEVER, Observable, Subscription } from 'rxjs';
import type { Subscriber, TeardownLogic } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import type { ExprPairedQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import {
  ExpressionSlot,
  type ExpressionSlotValue,
} from '../../../runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { holdOutputs } from '../../../util/hold_outputs.ts';
import { documentQueryDefinition } from './document_query_definition.ts';
import { joinPairedQuery, type PairedQueryResult } from './paired_query_join.ts';
import { PairedQueryDefinitionNode } from './paired_query_definition_node.ts';
import {
  planPairedQueryRuns,
  resolveBackground,
  type PairedQueryRun,
} from './paired_query_runs.ts';
import { pairedQueryAliases } from './paired_query_plan.ts';
import { queryContextStreams } from './query_context_streams.ts';
import { QueryPipeline } from './query_pipeline.ts';
import { SQLTextInterpolationError } from './query_errors.ts';
import { findBackgroundInterpolations } from './sql_text_interpolation.ts';

/**
 * `@expr/paired_query`.
 *
 * Runs the planned sub-queries as ordinary `@expr/query` /
 * `@expr/timeseries_query` queries, so each gets its own `DBQueryContext`,
 * window macros, and stamped time context, then joins their results into one
 * table.
 *
 * The plan depends on the resolved `background` and on whether the window
 * has a comparison. Until the background resolves, and when it fails, the
 * plan has no background; until the window emits, it has no comparison.
 * Each planned step runs in the pipeline at its position, and the pipelines
 * past the end of the plan are disposed.
 */
class PairedQueryExpression extends ExpressionInstance<ExprPairedQueryInput, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  private readonly background: ExpressionSlot<unknown>;
  private readonly hasComparison$: Observable<boolean>;
  private readonly joined = new SwitchedOutput<Table>(this.env.owner);
  private readonly pipelines: QueryPipeline[] = [];
  private input: ExprPairedQueryInput | null = null;
  private aliases: string[] = [];
  /** The latest runtime of the context, or `null` before one was received. */
  private runtime: FrameRuntime | null = null;
  private resolvedBackground: unknown = undefined;
  private hasComparison = false;
  private node: PairedQueryDefinitionNode | null = null;
  private nodeRuntime: FrameRuntime | null = null;
  private nodeInput: ExprPairedQueryInput | null = null;
  private runs: PairedQueryRun[] | null = null;
  /** The subscriber whose subscription follows the plan, or `null` while none does. */
  private subscriber: Subscriber<Table> | null = null;
  private backgroundSubscription: Subscription | null = null;
  /** Whether the subscription is being set up, which plans once at its end. */
  private connecting = false;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.background = new ExpressionSlot(env);
    // Only whether a comparison is set changes the plan, so window changes
    // do not re-plan.
    this.hasComparison$ = queryContextStreams(env.context).timerange$.pipe(
      map((timerange) => timerange?.comparison !== undefined),
      distinctUntilChanged(),
    );
    this.output$.next(new Observable<Table>(this.subscribe));
  }

  next(input: ExprPairedQueryInput): void {
    if (input === this.input) {
      return;
    }
    const previous = this.input;
    if (previous === null || input.background !== previous.background) {
      // `background` resolves before the sub-queries are built, so the query
      // walk would only see its resolved SQL text.
      const [found] = findBackgroundInterpolations(input.background, '/background');
      if (found !== undefined) {
        throw new SQLTextInterpolationError(found.expression, 'background');
      }
    }
    this.input = input;
    try {
      if (previous === null || input.select !== previous.select) {
        this.aliases = pairedQueryAliases(input.select);
      }
      this.background.set(input.background as ExpressionSlotValue<unknown>);
      if (this.subscriber !== null && this.backgroundSubscription?.closed !== false) {
        this.followBackground();
      }
      this.plan();
    } catch (error) {
      // Unset, so `next` with the same input runs again.
      this.input = null;
      throw error;
    }
  }

  dispose(): void {
    this.background.dispose();
    for (const pipeline of this.pipelines) {
      pipeline.dispose();
    }
    this.pipelines.length = 0;
    this.joined.complete();
    this.output$.complete();
  }

  /** Plans the runs of the latest runtime, background, and comparison, and runs each step. */
  private plan(): void {
    const runtime = this.runtime;
    const input = this.input;
    if (runtime === null || input === null || this.connecting) {
      return;
    }
    let paired = this.node;
    if (paired === null || runtime !== this.nodeRuntime || input !== this.nodeInput) {
      paired =
        documentQueryDefinition(runtime.frame, '@expr/paired_query', input) ??
        new PairedQueryDefinitionNode(input);
      this.node = paired;
      this.nodeRuntime = runtime;
      this.nodeInput = input;
    }
    const runs = paired.runs(
      resolveBackground(this.resolvedBackground),
      this.hasComparison,
      planPairedQueryRuns,
    );
    if (runs === this.runs) {
      return;
    }
    const pipelines = this.pipelines;
    // While subscribed, every pipeline stays subscribed until the new join
    // has subscribed it, so a step whose query is unchanged keeps its
    // execution.
    const held =
      this.subscriber === null ? null : holdOutputs(pipelines.map((pipeline) => pipeline.output$));
    try {
      if (held !== null) {
        // Detached before the steps switch, so no step's new result is joined
        // with the previous results of the others.
        this.joined.next(NEVER);
      }
      for (let i = 0; i < runs.length; i++) {
        (pipelines[i] ??= new QueryPipeline(this.env)).set(runs[i].query);
      }
      for (let i = runs.length; i < pipelines.length; i++) {
        pipelines[i].dispose();
      }
      pipelines.length = runs.length;
      this.runs = runs;
      const aliases = this.aliases;
      this.joined.next(
        combineLatest(pipelines.map((pipeline) => pipeline.output$)).pipe(
          map((tables) => {
            const results: PairedQueryResult[] = tables.map((table, index) => ({
              step: runs[index].step,
              table,
            }));
            return joinPairedQuery(results, aliases);
          }),
        ),
      );
    } finally {
      held?.unsubscribe();
    }
  }

  /** Records each value of the background slot and plans with it. A failed background reads as none. */
  private followBackground(): void {
    this.backgroundSubscription = this.background.output$.subscribe({
      next: (value) => {
        this.resolvedBackground = value;
        this.replan();
      },
      error: () => {
        this.resolvedBackground = undefined;
        this.replan();
      },
    });
  }

  private replan(): void {
    const subscriber = this.subscriber;
    try {
      this.plan();
    } catch (error) {
      subscriber?.error(error);
    }
  }

  private readonly subscribe = (subscriber: Subscriber<Table>): TeardownLogic => {
    this.subscriber = subscriber;
    this.connecting = true;
    const subscriptions = new Subscription();
    this.followBackground();
    subscriptions.add(
      this.hasComparison$.subscribe({
        next: (hasComparison) => {
          this.hasComparison = hasComparison;
          this.replan();
        },
        error: () => {
          this.hasComparison = false;
          this.replan();
        },
      }),
    );
    subscriptions.add(
      this.env.context.value$(FrameRuntimeContext).subscribe({
        next: (runtime) => {
          this.runtime = runtime;
          this.replan();
        },
        error: (error: unknown) => subscriber.error(error),
      }),
    );
    this.connecting = false;
    this.replan();
    if (!subscriber.closed) {
      subscriptions.add(this.joined.subscribe(subscriber));
    }
    return () => {
      this.subscriber = null;
      this.backgroundSubscription?.unsubscribe();
      this.backgroundSubscription = null;
      subscriptions.unsubscribe();
    };
  };
}

export default PairedQueryExpression;
