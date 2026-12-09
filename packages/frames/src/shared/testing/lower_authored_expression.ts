import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type {
  AnyQueryExpression,
  AnyQueryInputValue,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import {
  structuredQueryNode,
  type AuthoredStructuredQueryNode,
} from '../blocks/nodes/expressions/query/authored_structured_query_node.ts';
import type {
  LoweredQuery,
  QueryAmbientContext,
  QueryExpressionType,
} from '../blocks/nodes/expressions/query/lower_query_expression.ts';

/** The query node of `expr`, as a caller that holds `expr` keeps it. */
export function authoredQueryOf(expr: AnyQueryExpression): AuthoredStructuredQueryNode {
  const [type, input] = Object.entries(expr)[0] as [QueryExpressionType, AnyQueryInputValue];
  return structuredQueryNode(type, input, null);
}

/**
 * Lowers `expr`, an expression without `@expr/*` values in its value
 * positions, as `useResolvedQuery` lowers an input no document authored.
 */
export function lowerAuthoredExpression(
  expr: AnyQueryExpression,
  ambient: QueryAmbientContext,
  dialect: QueryDialect,
): LoweredQuery {
  const query = authoredQueryOf(expr);
  return query.lower(query.walk.reconstruct([]), ambient, dialect);
}
