import { of } from 'rxjs';
import { toArrowType } from '@noemata/frames-schema/values/column_type_spec.ts';
import { Table } from '@noemata/table/table.ts';
import type { ExprEmptyTableInput } from '@noemata/frames-schema/blocks/nodes/expressions/empty_table/empty_table_schema.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';

/**
 * `@expr/empty_table`: a zero-row {@link Table} with the declared column
 * types. The input is the whole definition.
 */
class EmptyTableExpression extends ExpressionInstance<ExprEmptyTableInput, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  private input: ExprEmptyTableInput | null = null;

  next(input: ExprEmptyTableInput): void {
    if (input === this.input) {
      return;
    }
    const names = Object.keys(input);
    const table = Table.fromArrays(Object.fromEntries(names.map((name) => [name, []])), {
      types: Object.fromEntries(names.map((name) => [name, toArrowType(input[name])])),
    });
    this.output$.next(of(table));
    this.input = input;
  }

  dispose(): void {
    this.output$.complete();
  }
}

export default EmptyTableExpression;
