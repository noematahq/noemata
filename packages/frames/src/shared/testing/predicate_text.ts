import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  viewScopeRecord,
  type BoundViewScope,
  type ViewScope,
  type ViewScopeRecord,
  type ViewScopeShape,
} from '../view/model/view_scope.ts';

/**
 * A predicate node as text: authored SQL as written, a text leaf's SQL, and
 * any other node rendered by the test dialect.
 */
export function predicateText(node: QueryExpressionNode): string {
  if (node.kind === 'authored') {
    return predicateText(node.body.expression);
  }
  if (node.kind === 'syntax') {
    return node.text;
  }
  return testDialect.render(node).sql;
}

/** The expression an authored node authors, and any other node as it is. */
export function authoredExpression<T extends string | QueryExpressionNode>(
  node: T,
): T | QueryExpressionNode {
  return typeof node !== 'string' && node.kind === 'authored' ? node.body.expression : node;
}

/** A route scope with its `where` nodes as text, for `toEqual`. */
export function serializeRouteScope(
  scope: ViewScope,
): Omit<ViewScopeShape, 'where'> & { where: string[] } {
  return {
    params: scope.params,
    bindings: scope.bindings,
    where: scope.where.map(predicateText),
  };
}

/**
 * A route scope with the values of one route, as the record a workflow view
 * hash reads, with its `where` nodes as text, for `toEqual`.
 */
export function serializeBoundScope({
  scope,
  values,
}: BoundViewScope): Omit<ViewScopeRecord, 'where'> & { where: string[] } {
  return { ...viewScopeRecord(scope, values), where: scope.where.map(predicateText) };
}
