import { Column } from '@noemata/table/column.ts';
import { describe } from '@noemata/table/describe.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprFilterInput } from '@noemata/frames-schema/blocks/nodes/expressions/filter/filter_schema.ts';
import { expectTable } from '../../../../values/lift.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import type { SourceStream } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';

/**
 * `@expr/filter`: the rows of the source table whose `where` predicate is
 * `true` (null and false drop the row, as SQL `WHERE` does). The predicate
 * is evaluated by `@expr/cel` over the same `from`, which returns a per-row
 * boolean {@link Column}.
 */
class FilterExpression extends ExpressionInstance<ExprFilterInput, Table> {
  readonly output$: SourceStream<Table>;
  private readonly from: ExpressionSlot<unknown>;
  private readonly predicate: ExpressionSlot<unknown>;
  private readonly stages: Stages;
  private input: ExprFilterInput | null = null;
  private source: Expression | null = null;
  private where: string | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot<unknown>(env);
    this.predicate = new ExpressionSlot<unknown>(env);
    this.stages = new Stages(env);
    this.output$ = this.stages.map(
      [this.from, this.predicate],
      (source, predicate) => {
        const table = expectTable(source);
        if (!(predicate instanceof Column)) {
          throw new TypeError(
            `@expr/filter: where expression must return a Column, got ${describe(predicate)}.`,
          );
        }
        return table.filter(predicate);
      },
      { share: 'replay' },
    );
  }

  next(input: ExprFilterInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    const where = String(props.where);
    this.from.set(from);
    if (from !== this.source || where !== this.where) {
      // The predicate re-embeds `from`, so it reads the same compile context.
      this.predicate.set({ '@expr/cel': [from, { expression: where }] });
      this.source = from;
      this.where = where;
    }
    this.input = input;
  }

  dispose(): void {
    this.from.dispose();
    this.predicate.dispose();
    this.stages.dispose();
  }
}

export default FilterExpression;
