import type {
  Expression,
  ExpressionOperator,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expectTable } from '../../../../values/lift.ts';
import { applyOperator } from '../apply_operator.ts';
import { tableColumnsExpression } from '../table_entry_slots.ts';

/**
 * `@expr/map`: the source table with existing columns replaced in place.
 *
 * Each entry's key names the column to replace; its value is an
 * {@link ExpressionOperator} that sees **only that column** (injected as its
 * `from`) and must return a `Column`. The column is extracted with
 * `@expr/_fn`, so any cell-map operator composes through the standard
 * evaluation path.
 *
 * Like `@expr/derive`, all entries see the original source; they cannot
 * observe each other's replacements. Chain `@expr/map` steps inside
 * `@expr/pipeline` for sequential edits.
 */
const MapExpression = tableColumnsExpression<ExpressionOperator>({
  label: '@expr/map: column',
  promote: promoteOverColumn,
  splice: (table, columns) => table.map(columns),
});

/**
 * Promotes an entry to a standalone expression whose `from` is the named
 * existing column, extracted from the source table with `@expr/_fn`.
 */
function promoteOverColumn(entry: ExpressionOperator, from: Expression, name: string): Expression {
  const columnFrom: Expression = {
    '@expr/_fn': [from, { callback: (table: unknown) => expectTable(table).getChild(name) }],
  } as Expression;
  return applyOperator(entry, columnFrom);
}

export default MapExpression;
