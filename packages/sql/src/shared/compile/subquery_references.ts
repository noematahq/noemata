import type { NodeRead } from '../node_read.ts';
import type { QueryQueryExpressionNode } from '../query_node.ts';
import { readExpressionsIn } from './expression_reads.ts';

/**
 * The `IN` and scalar subqueries inside the children of `node`, each read in
 * its environment.
 */
export function expressionSubqueryReads(node: NodeRead): NodeRead<QueryQueryExpressionNode>[] {
  const found: NodeRead<QueryQueryExpressionNode>[] = [];
  readExpressionsIn(node, (expression) => {
    if (expression.is('scalar_subquery')) {
      found.push(expression.field('query'));
    } else if (expression.is('in') && 'subquery' in expression.node.body.source) {
      found.push(expression.read(expression.node.body.source.subquery)!);
    }
    return true;
  });
  return found;
}
