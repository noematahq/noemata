import type { CatalogClausesInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { ExprUnboundQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/query/unbound_query_schema.ts';
import type { CATALOG_EXPRESSIONS } from './resolve_catalog_paths.ts';

/** Query source name for the table listed by a catalog expression. */
export const CATALOG_TABLE = '_catalog';

/** The expression types that list a table and query it when their input has a clause. */
export type ListedTableExpressionType =
  (typeof CATALOG_EXPRESSIONS)[number] | '@expr/from_view_tables' | '@expr/from_view_measures';

/** Whether `input` has a `where`, `order_by`, or `limit` clause, which runs a query over the listed table. */
export function hasCatalogClauses(input: CatalogClausesInput): boolean {
  return input.where !== undefined || input.order_by !== undefined || input.limit !== undefined;
}

/**
 * The input of the `@expr/unbound_query` that applies a catalog expression's
 * `where`, `order_by`, and `limit` to the listed table.
 */
export function catalogQueryInput(input: CatalogClausesInput): ExprUnboundQueryInput {
  const { where, order_by, limit } = input;
  return {
    from: CATALOG_TABLE,
    select: ['*'],
    ...(where !== undefined && { where }),
    ...(order_by !== undefined && { order_by }),
    ...(limit !== undefined && { limit }),
  };
}
