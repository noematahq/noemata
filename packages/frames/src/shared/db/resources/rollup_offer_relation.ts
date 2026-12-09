import { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../../view/model/view_scalar_node.ts';
import { NO_RELATION_RESOURCES, ViewRelationNode } from '../../view/model/view_relation_node.ts';

/**
 * The view table over a rollup's target that a level reads in place of
 * `source`: a declaration of the physical table `table` under the name of
 * `source`, with `scalars` as its scalars, the column `bucket` as its
 * timestamp, and no predicate, no series shape and no route predicates.
 * The target's dimension columns carry the names of the dimensions, so a
 * level reads a dimension as a column of the target.
 *
 * The relation reads the builders and the dialect of `source`, so its nodes
 * belong to the interning table of the document that authors `source`.
 */
export function rollupReadRelation(
  source: ParameterizedViewRelationNode,
  table: string,
  scalars: ReadonlyMap<string, ViewExpressionScalarNode>,
  bucket: string,
): ParameterizedViewRelationNode<ViewExpressionScalarNode> {
  const { viewRelation } = source;
  const relation = new ViewRelationNode(
    viewRelation.name,
    // A rollup's target is an object of the deployment, which no `table` entry declares.
    { declaration: { table, declared: null } },
    {
      where: [],
      scalars,
      params: new Map(),
      parameters: [],
      timestamp: viewRelation.cached.ident(bucket),
      timeseries: undefined,
      relation: undefined,
      extendsShape: false,
      disableAutoScope: true,
    },
    [],
    viewRelation.document,
    viewRelation.dialect,
    NO_RELATION_RESOURCES,
  );
  return new ParameterizedViewRelationNode(
    viewRelation.name,
    relation,
    source.scope,
    relation.lower(),
    undefined,
    [],
    {},
  );
}
