import { ReplaySubject, type Observable } from 'rxjs';
import type { QueryColumnIdentifierText } from '@noemata/sql/query_fragment.ts';
import type { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  DensifyFillValue,
  ExprDensifyInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import { expectTable } from '../../../../values/lift.ts';
import { optionalContextValue$ } from '../../../runtime/context/optional_context_value.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { constantSource, deferSource } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import {
  consumerNodeContext,
  executionTracking$,
  trackExecution,
} from '../query/track_execution.ts';
import { DensifyPlan } from './densify_plan.ts';
import { densify } from './densify.ts';

/** Shared so every `by`-less densify passes the same series list. */
const EMPTY_SERIES: string[] = [];

/** The parameters of one densification and the plan an engine executes them with. */
interface DensifyParameters {
  along: QueryColumnIdentifierText;
  by: readonly QueryColumnIdentifierText[];
  fill: DensifyFillValue;
  plan: DensifyPlan;
}

/**
 * `@expr/densify`: the source table with the missing cells along `along`
 * filled in. With a frame runtime, the engine executes the densification as an
 * in-memory plan; without one, it runs on this thread.
 */
class DensifyExpression extends ExpressionInstance<ExprDensifyInput, Table> {
  readonly output$: Observable<Table>;
  private readonly from: ExpressionSlot<unknown>;
  private readonly parameters$ = new ReplaySubject<DensifyParameters>(1);
  private readonly stages: Stages;
  private input: ExprDensifyInput | null = null;
  private parameters: DensifyParameters | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot<unknown>(env);
    const stages = new Stages(env);
    this.stages = stages;
    const context = env.context;
    const runtime$ = optionalContextValue$(FrameRuntimeContext, context);
    const tracking$ = executionTracking$(context, stages);
    const densified$ = deferSource(() => {
      // The node that subscribes or evaluates, applied around each execution.
      const node = consumerNodeContext(env.telemetry);
      return stages.switchMap(
        [this.parameters$, this.from, runtime$, tracking$],
        (parameters, value, runtime, tracking) => {
          const table = expectTable(value);
          const engine = runtime?.engine;
          if (engine === undefined) {
            return constantSource(densify(table, parameters));
          }
          const planned = parameters.plan.plan(table);
          return trackExecution(
            env.executions,
            engine.executeInMemory(planned.plan, planned.tables, { parameters: [] }),
            { tracking, node, project: planned.finish },
          );
        },
      );
    });
    this.output$ = stages.map([densified$], (table) => table, { share: 'replay' });
  }

  next(input: ExprDensifyInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    this.from.set(from);
    const along = props.along;
    const by = props.by ?? EMPTY_SERIES;
    const fill = props.fill ?? null;
    const previous = this.parameters;
    if (
      previous === null ||
      previous.along !== along ||
      previous.by !== by ||
      previous.fill !== fill
    ) {
      this.parameters = { along, by, fill, plan: new DensifyPlan(along, by, fill) };
      this.parameters$.next(this.parameters);
    }
    this.input = input;
  }

  dispose(): void {
    this.from.dispose();
    this.parameters$.complete();
    this.stages.dispose();
  }
}

export default DensifyExpression;
