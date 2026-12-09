import { q, type QueryBuilder, type QueryNode } from '@noemata/sql/query_node.ts';
import type {
  QuerySyntax,
  QuerySyntaxPosition,
  QuerySyntaxReading,
} from '@noemata/sql/query_syntax.ts';
import type {
  ClickHouseExpression,
  ClickHouseGroupingElement,
  ClickHouseIdentifier,
  ClickHouseNode,
  ClickHouseQueryExpression,
  ClickHouseRelation,
  ClickHouseSort,
} from './ast.ts';
import { readSyntaxTree, type ClickHousePositionTrees } from './syntax_trees.ts';
import { checkedStatement, checkStatement } from './text_syntax.ts';
import {
  toQueryExpressionNode,
  toQueryGroupingElementNode,
  toQueryIdentifierNode,
  toQueryNode,
  toQueryRelationNode,
  toQuerySelectItemNode,
  toQuerySortNode,
  type ReduceOptions,
} from './to_query_node.ts';

/**
 * The builders of a reduction of `syntax`'s tree. A syntax that an interning
 * table stores reduces with the cached builders of that table, so the nodes
 * of a reduction are the nodes of the syntax's reading. A reduction with
 * bound values builds each value as an uncached leaf, and a node that holds
 * one is uncached, so the table stores only the subtrees without values,
 * which every reduction of the syntax shares. A syntax that no table stores
 * reduces with `q.uncached`.
 */
export function reductionBuilders(syntax: QuerySyntax): QueryBuilder {
  return syntax.table?.cached ?? q.uncached;
}

/**
 * The reading of `syntax`: its text parsed with the grammar of its position
 * and reduced to a node, built with the cached builders of the table that
 * stores the syntax, and with `q.uncached` for a syntax that no table stores.
 * The tree is the one parse of the text, or the decoding of the fragment
 * that an earlier parse kept (`readSyntaxTree`). The reading is the first
 * read of nearly every interned syntax, so it reduces the parser's tree; it
 * decodes once when a render or the facts of the text were read first. The
 * syntax keeps the reading, so this runs once per syntax. A statement that
 * parses but fails the statement checks, such as one with a trailing
 * `FORMAT`, throws.
 */
export function readClickHouseSyntax(syntax: QuerySyntax): QuerySyntaxReading {
  const tree = readSyntaxTree(syntax);
  if ('failure' in tree) {
    return { unreadable: tree.failure };
  }
  const build = reductionBuilders(syntax);
  return {
    node: reduceSyntaxTree(
      syntax.position,
      tree.tree as ClickHousePositionTrees[QuerySyntaxPosition],
      { build },
      () => build.syntax.name(syntax.text),
    ),
  };
}

/**
 * Reduces the tree of a text in `position`. `nameLeaf` builds the leaf a name
 * with an unbound `Identifier` placeholder stays, which has no identifier
 * node.
 */
export function reduceSyntaxTree(
  position: QuerySyntaxPosition,
  tree: ClickHousePositionTrees[QuerySyntaxPosition],
  options: ReduceOptions,
  nameLeaf: () => QueryNode,
): QueryNode {
  // Each grammar position parses to its own tree type (`PARSERS` in `syntax_trees.ts`).
  switch (position) {
    case 'expression':
      return toQueryExpressionNode(tree as ClickHouseExpression, options).node;
    case 'relation':
    case 'from_clause':
      return toQueryRelationNode(tree as ClickHouseRelation, options).node;
    case 'statement':
      return toQueryNode(
        checkedStatement(checkStatement({ tree: tree as ClickHouseQueryExpression })),
        options,
      ).node;
    case 'select_item':
      return toQuerySelectItemNode(tree as ClickHouseExpression, options).node;
    case 'sort_item':
      return toQuerySortNode(tree as ClickHouseSort, options).node;
    case 'grouping_element':
      return toQueryGroupingElementNode(tree as ClickHouseGroupingElement, options).node;
    case 'name':
      return toQueryIdentifierNode(tree as ClickHouseIdentifier, options) ?? nameLeaf();
  }
}

/** The ClickHouse nodes of a position's tree whose tables the text reads. */
export function treeNodes(
  position: QuerySyntaxPosition,
  tree: ClickHousePositionTrees[QuerySyntaxPosition],
): readonly ClickHouseNode[] {
  switch (position) {
    case 'sort_item':
      return [(tree as ClickHouseSort).expression];
    case 'grouping_element': {
      const element = tree as ClickHouseGroupingElement;
      return 'expression' in element
        ? [element.expression]
        : 'rollup' in element
          ? element.rollup
          : 'cube' in element
            ? element.cube
            : element.grouping_sets.flat();
    }
    case 'name':
      return [];
    default:
      return [tree as ClickHouseNode];
  }
}
