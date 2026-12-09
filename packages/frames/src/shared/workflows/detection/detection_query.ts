import {
  q,
  type QueryExpressionNode,
  type QuerySelectListItemNode,
} from '@noemata/sql/query_node.ts';
import type { DynamicQuerySelectItem } from '@noemata/sql/structured_query.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import type { AuthoredQueryExecutionOptions } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_execution_options.ts';

/** The execution settings a composed statement declares at its root; a sub-query declares none. */
export type DetectionQuerySettings = Pick<AuthoredQueryExecutionOptions, 'settings' | 'timeout'>;

/**
 * The settings of a statement whose outer join must read NULL on its
 * unmatched side: ClickHouse fills a non-nullable column there with the
 * type's default unless `join_use_nulls` is set, and `coalesce` over the
 * join keys would then pick `''` over the real value.
 */
export const NULL_EXTENDED_JOIN_SETTINGS: DetectionQuerySettings = {
  settings: { clickhouse: { join_use_nulls: 1 } },
};

/**
 * A structured `SELECT` item accepting either a pre-built expression or a
 * bare `{ identifier }` shape.
 */
export type SelectItem = DynamicQuerySelectItem<never, QueryExpressionNode>;

export const item = (
  alias: string,
  expression: QueryExpressionNode | { identifier: string },
): SelectItem => aliasedSelectItem<never, QueryExpressionNode>(alias, expression);

/** A structured column item under its own name. */
export const column = (name: string): SelectItem => item(name, q.uncached.ident(name));

/**
 * The column `item` selects into: its alias, or the column a plain
 * identifier item reads. Throws for an item without a static name, such as a
 * star or text, which a detection statement does not select.
 */
export function selectItemName(item: QuerySelectListItemNode): string {
  const name = namedSelectItem(item);
  if (name === null) {
    throw new TypeError(`A detection statement selects a ${item.kind} item without a column name.`);
  }
  return name;
}

/** The column `item` names, or `null` for an item the database names, such as a star or an unaliased expression. */
export function namedSelectItem(item: QuerySelectListItemNode): string | null {
  if (item.kind === 'aliased_select_item') {
    return item.body.alias.body;
  }
  if (item.kind === 'select_item') {
    const { expression } = item.body;
    if (expression.kind === 'identifier' && typeof expression.body === 'string') {
      return expression.body;
    }
  }
  return null;
}

/** A string literal node, as a template's `string` slot accepts it. */
export type QueryStringLiteralNode = ReturnType<typeof q.uncached.string>;

/** A number literal node, as a template's `number` slot accepts it. */
export type QueryNumberLiteralNode = ReturnType<typeof q.uncached.number>;
