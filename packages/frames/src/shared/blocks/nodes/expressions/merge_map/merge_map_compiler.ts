import { ReplaySubject } from 'rxjs';
import { mergeMapColumn } from '@noemata/table/map_column.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ExpressionOperator } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprMergeMapInput } from '@noemata/frames-schema/blocks/nodes/expressions/merge_map/merge_map_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import type { SourceStream } from '../../../runtime/expressions/expression_source.ts';
import { entryColumn, promoteToStandalone, TableEntrySlots } from '../table_entry_slots.ts';

/**
 * `@expr/merge_map`: the source table with `entries` layered over the map
 * column named by `into`, spliced back under that name, so successive steps
 * build one map up rather than spreading its keys across columns. Each entry
 * is evaluated like an `@expr/derive` column (a CEL string or an operator over
 * the source) and must return a column.
 */
class MergeMapExpression extends ExpressionInstance<ExprMergeMapInput, Table> {
  readonly output$: SourceStream<Table>;
  private readonly entries: TableEntrySlots<string | ExpressionOperator>;
  private readonly into$ = new ReplaySubject<string>(1);
  private into: string | null = null;
  private input: ExprMergeMapInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.entries = new TableEntrySlots(env, promoteToStandalone);
    this.output$ = this.entries.stages.map(
      [this.into$, this.entries.table$, this.entries.entries$],
      (into, table, { names, values }) => {
        const entries = new Map(
          names.map((name, index) => [
            name,
            entryColumn('@expr/merge_map: entry', name, values[index]),
          ]),
        );
        const existing = table.names.includes(into);
        const merged = mergeMapColumn({
          base: existing ? table.getChild(into) : null,
          entries,
          numRows: table.numRows,
        });
        // A rebuilt map replaces the column it merged, so the schema keeps
        // one entry for the name and its original position.
        const entry = { [into]: { column: merged } };
        return existing ? table.map(entry) : table.derive(entry);
      },
      { share: 'replay' },
    );
  }

  next(input: ExprMergeMapInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    this.entries.set(from, props.entries);
    if (props.into !== this.into) {
      this.into = props.into;
      this.into$.next(props.into);
    }
    this.input = input;
  }

  dispose(): void {
    this.entries.dispose();
    this.into$.complete();
  }
}

export default MergeMapExpression;
