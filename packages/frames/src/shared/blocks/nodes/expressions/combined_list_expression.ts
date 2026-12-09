import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../runtime/expressions/expression_instance.ts';
import type { ExpressionSlotValue } from '../../runtime/expressions/expression_slot.ts';
import { ExpressionSlotList } from '../../runtime/expressions/expression_slot_list.ts';
import { Stages } from '../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../runtime/expressions/switched_output.ts';

/**
 * Returns an instance class whose input is a list of values, each evaluated
 * in its own slot of an {@link ExpressionSlotList}, and whose output is the
 * latest value of every item passed through `project`. An empty list emits
 * `project([])`. The stage over the items is rebuilt only when the number of
 * items changes.
 */
export function combinedListExpression<TOutput>(
  project: (values: unknown[]) => TOutput,
): ExpressionInstanceClass<readonly ExpressionSlotValue<unknown>[], TOutput> {
  return class CombinedListExpression extends ExpressionInstance<
    readonly ExpressionSlotValue<unknown>[],
    TOutput
  > {
    readonly output$ = new SwitchedOutput<TOutput>(this.env.owner);
    private readonly items: ExpressionSlotList<unknown>;
    private readonly stages: Stages;
    private input: readonly ExpressionSlotValue<unknown>[] | null = null;

    constructor(env: ExpressionEnvironment) {
      super(env);
      this.items = new ExpressionSlotList<unknown>(env);
      this.stages = new Stages(env);
    }

    next(input: readonly ExpressionSlotValue<unknown>[]): void {
      if (input === this.input) {
        return;
      }
      const first = this.input === null;
      const changed = this.items.set(input);
      this.input = input;
      if (changed || first) {
        const outputs = this.items.outputs$;
        this.output$.next(
          this.stages.map(outputs, (...values: unknown[]) => project(values), {
            share: 'replay',
          }),
        );
      }
    }

    dispose(): void {
      this.items.dispose();
      this.stages.dispose();
      this.output$.complete();
    }
  };
}
