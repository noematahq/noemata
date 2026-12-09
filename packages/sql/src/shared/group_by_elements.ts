import type { NodeRead } from './node_read.ts';
import type {
  QueryExpressionNode,
  QueryGroupingElementNode,
  QueryGroupingSetNode,
  QuerySelectNode,
} from './query_node.ts';

/** The grouping elements of `select`'s `GROUP BY`, read in its environment; empty without one. */
export function groupByElements(
  select: NodeRead<QuerySelectNode>,
): NodeRead<QueryGroupingElementNode>[] {
  const clause = select.optional('group_by');
  return clause === undefined ? [] : clause.readList(clause.node.body);
}

/** Every expression a `GROUP BY` names, through grouping sets, rollups and cubes. */
export function groupingExpressions(
  elements: readonly NodeRead<QueryGroupingElementNode | QueryGroupingSetNode>[],
): NodeRead<QueryExpressionNode>[] {
  return elements.flatMap((element): NodeRead<QueryExpressionNode>[] => {
    if (element.is('grouping_sets')) {
      return groupingExpressions(element.list('sets'));
    }
    if (element.is('rollup') || element.is('cube')) {
      return element.list('elements').flatMap((set) => set.readList(set.node.body));
    }
    if (element.is('expressions')) {
      return element.readList(element.node.body);
    }
    // The remaining grouping elements are expressions.
    return [element as NodeRead<QueryExpressionNode>];
  });
}
