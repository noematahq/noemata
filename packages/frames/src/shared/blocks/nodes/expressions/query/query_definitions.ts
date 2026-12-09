import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { CatalogClausesInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { ExprGroupingSetInput } from '@noemata/frames-schema/blocks/nodes/expressions/grouping_set/grouping_set_schema.ts';
import type { AnyQueryInputValue } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import type { ExprPairedQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';
import { hasCatalogClauses, type ListedTableExpressionType } from '../catalog/catalog_query.ts';
import type { QueryExpressionType } from './lower_query_expression.ts';
import { PairedQueryDefinitionNode } from './paired_query_definition_node.ts';
import {
  QueryDefinitionNode,
  type QueryDefinitionFragment,
  type StructuredQueryDefinitionType,
} from './query_definition_node.ts';

/** The definition node class of each expression type whose compiler runs a query. */
export type QueryDefinitionNodes = Record<StructuredQueryDefinitionType, QueryDefinitionNode> & {
  '@expr/paired_query': PairedQueryDefinitionNode;
};

/** The input of each expression type whose compiler runs a query. */
export type QueryDefinitionInputs = Record<QueryExpressionType, AnyQueryInputValue> &
  Record<ListedTableExpressionType, CatalogClausesInput> & {
    '@expr/paired_query': ExprPairedQueryInput;
    '@expr/grouping_set': ExprGroupingSetInput;
  };

/** An expression type whose compiler runs a query. */
export type QueryDefinitionType = keyof QueryDefinitionNodes;

/** The definition node of any {@link QueryDefinitionType}. */
export type AnyQueryDefinitionNode = QueryDefinitionNodes[QueryDefinitionType];

/**
 * The family of each expression type. A family decides what an evaluation
 * looks up by its input and which query the expression runs:
 * - `query`: the fragment is the query expression. An evaluation looks the
 *   node up by the fragment's input, unless the input is the tuple
 *   `[from, props]`, which the expression folds into a new object.
 * - `listed_table`: an `@expr/unbound_query` over the listed table, when the
 *   input has a clause. Without one the expression runs no query.
 * - `grouping_set`: an `@expr/unbound_query` over one set of the source table.
 * - `paired_query`: the sub-queries that the paired query plans.
 */
const QUERY_DEFINITION_FAMILIES = {
  '@expr/query': 'query',
  '@expr/range_query': 'query',
  '@expr/timeseries_query': 'query',
  '@expr/unbound_query': 'query',
  '@expr/paired_query': 'paired_query',
  '@expr/grouping_set': 'grouping_set',
  '@expr/from_workflows': 'listed_table',
  '@expr/from_resources': 'listed_table',
  '@expr/from_connectors': 'listed_table',
  '@expr/from_secrets': 'listed_table',
  '@expr/from_templates': 'listed_table',
  '@expr/from_view_tables': 'listed_table',
  '@expr/from_view_measures': 'listed_table',
} as const satisfies Record<
  QueryDefinitionType,
  'query' | 'listed_table' | 'grouping_set' | 'paired_query'
>;

/** Whether the compiler of the expression type `type` runs a query through a definition node. */
export function isQueryDefinitionType(type: string): type is QueryDefinitionType {
  return Object.hasOwn(QUERY_DEFINITION_FAMILIES, type);
}

/** The family of the expression type `type`. */
export function queryDefinitionFamily<T extends QueryDefinitionType>(
  type: T,
): (typeof QUERY_DEFINITION_FAMILIES)[T] {
  return QUERY_DEFINITION_FAMILIES[type];
}

/**
 * Whether an evaluation of the fragment `{ [type]: input }` looks its
 * definition node up by `input`: an object, or the SQL text of a query
 * expression.
 */
export function readsQueryDefinition(type: QueryDefinitionType, input: unknown): boolean {
  const family = queryDefinitionFamily(type);
  if (typeof input === 'string') {
    return family === 'query';
  }
  if (input === null || typeof input !== 'object') {
    return false;
  }
  switch (family) {
    case 'query':
      return !Array.isArray(input);
    case 'listed_table':
      return hasCatalogClauses(input as CatalogClausesInput);
    case 'grouping_set':
    case 'paired_query':
      return true;
  }
}

/**
 * A new definition node for `fragment`, the fragment `{ [type]: input }` of a
 * document. The constructors only store their arguments.
 */
export function createQueryDefinition(
  type: QueryDefinitionType,
  fragment: QueryDefinitionFragment,
  cached: CachedQuery,
): AnyQueryDefinitionNode {
  return type === '@expr/paired_query'
    ? new PairedQueryDefinitionNode(fragment[type] as ExprPairedQueryInput)
    : new QueryDefinitionNode(type, fragment, cached);
}
