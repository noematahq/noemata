import type { CatalogClausesInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { ExprGroupingSetInput } from '@noemata/frames-schema/blocks/nodes/expressions/grouping_set/grouping_set_schema.ts';
import type {
  AnyQueryExpression,
  AnyQueryInputValue,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { catalogQueryInput } from '../catalog/catalog_query.ts';
import { groupingSetQueryInput } from '../grouping_set/grouping_set_query.ts';
import { AuthoredLowerings, type LoweringForms } from './lower_query_expression.ts';
import type { QueryDefinitionNode } from './query_definition_node.ts';
import { queryDefinitionFamily } from './query_definitions.ts';
import {
  walkQueryExpressions,
  type WalkQueryExpressionsResult,
} from './resolve_query_expressions.ts';

/**
 * The input of the `@expr/unbound_query` that an expression of `family`
 * composes from its `input`.
 */
export function composedQueryInput(
  family: 'listed_table' | 'grouping_set',
  input: unknown,
): AnyQueryInputValue {
  switch (family) {
    case 'listed_table':
      return catalogQueryInput(input as CatalogClausesInput);
    case 'grouping_set':
      return groupingSetQueryInput(input as ExprGroupingSetInput);
  }
}

function deriveExpression(definition: QueryDefinitionNode): AnyQueryExpression {
  const family = queryDefinitionFamily(definition.type);
  return family === 'query'
    ? (definition.body as AnyQueryExpression)
    : { '@expr/unbound_query': composedQueryInput(family, definition.body[definition.type]) };
}

function computeWalk(definition: QueryDefinitionNode): WalkQueryExpressionsResult {
  return walkQueryExpressions(queryDefinitionExpression(definition));
}

function buildLowerings(definition: QueryDefinitionNode, forms: LoweringForms): AuthoredLowerings {
  return new AuthoredLowerings(
    queryDefinitionExpression(definition),
    queryDefinitionWalk(definition).skeleton,
    forms,
    definition.cached,
  );
}

/**
 * The query expression that `definition` runs: its fragment for a query
 * expression, and the query composed from its input for `@expr/grouping_set`
 * and the expressions that list a table.
 */
export function queryDefinitionExpression(definition: QueryDefinitionNode): AnyQueryExpression {
  return definition.expression(deriveExpression);
}

/** The embedded sub-expressions and reconstruction of the query expression of `definition`. */
export function queryDefinitionWalk(definition: QueryDefinitionNode): WalkQueryExpressionsResult {
  return definition.walk(computeWalk);
}

/**
 * The lowerings of the skeleton of `definition` in the dialect of `forms`.
 *
 * @throws KeptByOtherDialectError when `definition` keeps lowerings built in another dialect.
 */
export function queryDefinitionLowerings(
  definition: QueryDefinitionNode,
  forms: LoweringForms,
): AuthoredLowerings {
  return definition.lowerings(forms, buildLowerings);
}
