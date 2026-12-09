import { combineLatest, first, map, switchMap } from 'rxjs';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { Table } from '@noemata/table/table.ts';
import type { EffectInput } from '@noemata/frames-schema/effects/effect_input.ts';
import type { AssertOptions } from '@noemata/frames-schema/effects/assert_schema.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { expectTable } from '../values/lift.ts';
import { AssertionFailedError, AssertionResultError } from './assert_errors.ts';
import { effectSourceExpression } from './effect_source_expression.ts';
import { triggerContextValue$ } from './trigger_context_value.ts';

/** Evaluate assertion SQL once over the resolved input, preserving that input on success. */
class AssertExpression extends ExpressionInstance<EffectInput<AssertOptions | string>, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  private readonly from: ExpressionSlot;
  private readonly errors: ExpressionSlot;
  private input: EffectInput<AssertOptions | string> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    this.errors = new ExpressionSlot(env);
  }

  next(input: EffectInput<AssertOptions | string>): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    const error = typeof props === 'string' ? props : props.error;
    this.from.set(effectSourceExpression(from));
    this.input = input;
    this.output$.next(
      combineLatest([
        triggerContextValue$('@expr/assert', this.env.context),
        this.from.output$,
      ]).pipe(
        first(),
        switchMap(([trigger, value]) => {
          trigger.signal.throwIfAborted();
          const table = expectTable(value);
          const alias = table.uniqueColumnName('assertion_error');
          // Reusing the resolved table prevents evaluating a preceding HTTP effect twice.
          this.errors.set({
            '@expr/query': [{ '@expr/literal': table }, { select: [{ as: { [alias]: error } }] }],
          });
          return this.errors.output$.pipe(
            first(),
            map((result) => {
              trigger.signal.throwIfAborted();
              const errors = expectTable(result).getChild(alias);
              for (const message of errors.toArray()) {
                if (message === null || message === '') {
                  continue;
                }
                if (typeof message !== 'string') {
                  throw new AssertionResultError();
                }
                throw new AssertionFailedError(message);
              }
              return table;
            }),
          );
        }),
        abortableShareReplay(),
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.errors.dispose();
    this.output$.complete();
  }
}

export { AssertExpression as assertCompiler };
