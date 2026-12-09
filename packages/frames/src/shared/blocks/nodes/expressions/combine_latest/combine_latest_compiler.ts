import type { ExprCombineLatestInput } from '@noemata/frames-schema/blocks/nodes/expressions/combine_latest/combine_latest_schema.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionSlotList } from '../../../runtime/expressions/expression_slot_list.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';

/**
 * `@expr/combine_latest`: the latest value of every input item, as an array.
 *
 * Each item is evaluated in its own slot. A changed item replaces the
 * instance in its slot, while the stage over the slot outputs is rebuilt only
 * when the number of items changes.
 */
class CombineLatestExpression extends ExpressionInstance<ExprCombineLatestInput, unknown[]> {
  readonly output$ = new SwitchedOutput<unknown[]>(this.env.owner);
  private readonly items: ExpressionSlotList<unknown>;
  private readonly stages: Stages;
  private input: ExprCombineLatestInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.items = new ExpressionSlotList<unknown>(env);
    this.stages = new Stages(env);
  }

  next(input: ExprCombineLatestInput): void {
    if (input === this.input) {
      return;
    }
    const first = this.input === null;
    const changed = this.items.set(input);
    this.input = input;
    if (changed || first) {
      const outputs = this.items.outputs$;
      this.output$.next(
        this.stages.map(outputs, (...values: unknown[]) => values, { share: 'replay' }),
      );
    }
  }

  dispose(): void {
    this.items.dispose();
    this.stages.dispose();
    this.output$.complete();
  }
}

export default CombineLatestExpression;
