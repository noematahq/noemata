import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { ViewExpressionScalarNode } from '../view/model/view_scalar_node.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import type { PendingTableDialect } from '../view/model/pending_table.ts';

/**
 * The reads of a pending table as fixture views state them: the table
 * function `empty_table` over one `'<name> <type>'` argument per column, and
 * `added_column('<type>', <default>)` for an added column, with `NULL` for a
 * column without a default.
 */
export const TEST_PENDING_TABLES: PendingTableDialect = {
  emptyTable: (columns) => ({
    table_function: {
      name: 'empty_table',
      arguments: Array.from(columns, ([name, type]) => `'${name} ${type}'`),
    },
  }),
  addedColumn: (column) => `added_column('${column.type}', ${column.default ?? 'NULL'})`,
};

/**
 * A view dialect over `query` whose measure lowering returns the scalars
 * unchanged, for tests whose views carry no measures.
 */
export function passThroughViewDialect(query: QueryDialect): ViewDialect {
  return {
    query,
    measures: (_table, subset) => subset as ReadonlyMap<string, ViewExpressionScalarNode>,
    pendingTables: TEST_PENDING_TABLES,
  };
}

/** The pass-through view dialect over the test dialect, which fixture views are built for. */
export const TEST_VIEW_DIALECT: ViewDialect = passThroughViewDialect(testDialect);
