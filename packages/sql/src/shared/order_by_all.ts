import { q } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QueryNode, QuerySortNode } from './query_node.ts';

/**
 * `ORDER BY ALL` as the IR carries it: a single sort over the expression text
 * `ALL`. The structured lowering emits it, a sort over it does not parse, and a
 * dialect prints it as the clause.
 */
export function orderByAllSort(): QuerySortNode {
  // eslint-disable-next-line @noemata/eslint-plugin/cached-query-builder -- a fixed leaf; `query_node.ts` imports this module, so no module constant can hold it
  return q.uncached.sort(q.cached.syntax.expression('ALL'));
}

/** Whether `sort` is the {@link orderByAllSort} spelling of `ORDER BY ALL`. */
export function isOrderByAllSort(sort: QuerySortNode): boolean {
  return isOrderByAllExpression(sort.body.expression);
}

/** Whether `expression`, read as written, is the expression text of an {@link orderByAllSort}. */
export function isOrderByAllExpression(expression: QueryNode): boolean {
  const text = QueryNodeBase.readThroughToText(expression);
  return text.kind === 'syntax' && /^\s*all\s*$/i.test(text.text);
}
