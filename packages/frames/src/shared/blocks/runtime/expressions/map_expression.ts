import type { Observable } from 'rxjs';
import type { ExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { ExpressionSlot, type ExpressionSlotValue } from './expression_slot.ts';
import { Stages } from './stages.ts';

/**
 * Returns an instance class whose input is one value, evaluated in an
 * {@link ExpressionSlot}, and whose output is each value of that slot passed
 * through `project`, as a stage.
 */
export function mapExpression<TValue, TOutput>(
  project: (value: TValue) => TOutput,
): ExpressionInstanceClass<ExpressionSlotValue<TValue>, TOutput> {
  return class MappedExpression extends ExpressionInstance<ExpressionSlotValue<TValue>, TOutput> {
    readonly output$: Observable<TOutput>;
    private readonly slot: ExpressionSlot<TValue>;
    private readonly stages: Stages;

    constructor(env: ExpressionEnvironment) {
      super(env);
      this.slot = new ExpressionSlot<TValue>(env);
      this.stages = new Stages(env);
      this.output$ = this.stages.map([this.slot], project, { share: 'replay' });
    }

    next(input: ExpressionSlotValue<TValue>): void {
      this.slot.set(input);
    }

    dispose(): void {
      this.slot.dispose();
      this.stages.dispose();
    }
  };
}
