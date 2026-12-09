import type { ExpressionOperator } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { promoteToStandalone, tableColumnsExpression } from '../table_entry_slots.ts';

/**
 * `@expr/derive`: the source table with new columns added.
 *
 * Each entry of `as` is either:
 *
 * - a **CEL string** — sugar for `{ '@expr/cel': { expression } }`.
 * - an **expression operator** — `{ '@expr/<id>': props }`, the
 *   pipeline-step form of `@expr/cel`, `@expr/densify`,
 *   `@expr/derive`, or `@expr/filter`.
 *
 * Derive promotes each entry to the standalone tuple form (`[from, props]`),
 * injecting the source table as `from`. **Every entry must produce a
 * `Column`**. Derive splices the columns into the source under their
 * declared keys in declaration order.
 *
 * All column entries see only the *source* table; they cannot reference each
 * other's results. Chain derived columns by splitting into separate
 * `@expr/derive` steps inside `@expr/pipeline`.
 */
const DeriveExpression = tableColumnsExpression<string | ExpressionOperator>({
  label: '@expr/derive: column',
  promote: promoteToStandalone,
  splice: (table, columns) => table.derive(columns),
});

export default DeriveExpression;
