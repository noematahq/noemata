import { first } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprEmitProps } from '@noemata/frames-schema/effects/emit_schema.ts';
import { expectTable } from '../values/lift.ts';
import { optionalContextValue$ } from '../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { Stages } from '../blocks/runtime/expressions/stages.ts';
import { TimerangeContext } from '../blocks/runtime/timerange_context.ts';
import { NODE_QUERY_TYPE } from '../blocks/nodes/expressions/query/node_query.ts';
import { createEmitProjection } from './emit_batch.ts';
import { prepareEmit, type PreparedEmitProps } from './prepared_emit.ts';
import { triggerContextValue$ } from './trigger_context_value.ts';

/**
 * The `@expr/emit` effect: each surviving input row becomes one
 * OTel log record handed to the trigger host's `emit` capability, exactly
 * once per journal checkpoint. A tap — its output is its input.
 *
 * One emit is one query over the in-memory input table (`emit_plan.ts`
 * folds the props into it): the shared `where`/`order_by`/`limit` shape the
 * row set, and every `{ sql: … }` value, narrowing child `where`, and
 * handlebars column read is a select item of that same query — so `multi`
 * is one evaluation with N projections, the input table is uploaded at most
 * once, and literals never compute anything in the database. Record
 * building from the projected table lives in `emit_records.ts`.
 *
 * Besides authored props, the input accepts a {@link PreparedEmitProps}
 * projection that the runtime planned before the run, so a caller that keeps
 * it across runs binds the same statement body on each.
 */
class EmitExpression extends ExpressionInstance<
  OperableExpressionInput<ExprEmitProps | PreparedEmitProps>,
  unknown
> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot;
  private readonly projected: ExpressionSlot;
  private readonly stages: Stages;
  private input: OperableExpressionInput<ExprEmitProps | PreparedEmitProps> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    this.projected = new ExpressionSlot(env);
    this.stages = new Stages(env);
  }

  next(input: OperableExpressionInput<ExprEmitProps | PreparedEmitProps>): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput<ExprEmitProps | PreparedEmitProps>(
      input,
    );
    const prepared = 'prepared' in props ? props.prepared : prepareEmit(props);
    this.from.set(from);
    // The operator invocation form: the input table as the driving relation
    // of the projection query.
    const type: string = NODE_QUERY_TYPE;
    this.projected.set({ [type]: [from, prepared] } as Expression);
    this.input = input;
    const context = this.env.context;
    const stages = this.stages;
    this.output$.next(
      stages.map(
        [
          triggerContextValue$('@expr/emit', context),
          stages.map([this.from], expectTable),
          this.projected,
          optionalContextValue$(TimerangeContext, context),
        ],
        (trigger, table, projected, timerange) => {
          trigger.emit.send({
            projection: createEmitProjection(
              prepared.children,
              expectTable(projected),
              trigger,
              timerange,
            ),
          });
          return table;
        },
        { share: 'replay', guard: first() },
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.projected.dispose();
    this.stages.dispose();
    this.output$.complete();
  }
}

export default EmitExpression;
