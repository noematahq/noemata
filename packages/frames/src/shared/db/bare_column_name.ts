import { NodeRead } from '@noemata/sql/node_read.ts';
import {
  QuerySyntaxNode,
  QueryUnqualifiedIdentifierNode,
  type QueryExpressionNode,
} from '@noemata/sql/query_node.ts';

const BARE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Returns the bare column name in `expression`, read through its template arguments, when it names one. */
export function bareColumnName(
  expression: QueryExpressionNode | NodeRead<QueryExpressionNode>,
): string | undefined {
  const { node } = NodeRead.from(expression);
  if (QueryUnqualifiedIdentifierNode.is(node)) {
    return node.body;
  }
  if (node instanceof QuerySyntaxNode) {
    const sql = node.text;
    return node.body.parameters === undefined && BARE_NAME.test(sql) ? sql : undefined;
  }
  return undefined;
}
