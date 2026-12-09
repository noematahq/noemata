import { combineLatest, first, map } from 'rxjs';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { toJSONSafe } from '@noemata/table/json_safe.ts';
import { Table } from '@noemata/table/table.ts';
import type { ExprLogProps } from '@noemata/frames-schema/effects/log_schema.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { triggerContextValue$ } from './trigger_context_value.ts';

/**
 * The `@expr/log` effect: record the input to the trigger's log
 * sink, exactly once per journal checkpoint. A tap — its output is its input,
 * so it can sit anywhere in a pipeline without changing the steps after it.
 * The record's `input` is the serialized step input: tables as row records,
 * everything forced JSON-safe by the same serializer checkpoints use.
 * Requires the trigger context (any trigger host can run it); registered only
 * through `registerEffectCompilers`, and a frame registry rejects the id
 * before this code ever loads.
 */
class LogExpression extends ExpressionInstance<OperableExpressionInput<ExprLogProps>, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot;
  private readonly message: ExpressionSlot;
  private input: OperableExpressionInput<ExprLogProps> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    this.message = new ExpressionSlot(env);
  }

  next(input: OperableExpressionInput<ExprLogProps>): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput<ExprLogProps>(input);
    this.from.set(from);
    // Evaluated in the received context: a scope step between this effect and
    // the root publishes through it, and a message reading a published name
    // (or workflow state) resolves against it.
    this.message.set(asExpression(props.message));
    this.input = input;
    this.output$.next(
      combineLatest([
        triggerContextValue$('@expr/log', this.env.context),
        this.from.output$,
        this.message.output$,
      ]).pipe(
        first(),
        map(([trigger, fromValue, message]) => {
          trigger.log({
            level: props.level ?? 'info',
            message: message === undefined || message === null ? null : String(message),
            input: toJSONSafe(fromValue instanceof Table ? fromValue.toRecords() : fromValue),
            runId: trigger.runId,
            stepIndex: trigger.stepIndex,
          });
          return fromValue;
        }),
        abortableShareReplay(),
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.message.dispose();
    this.output$.complete();
  }
}

export default LogExpression;
