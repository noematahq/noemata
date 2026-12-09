import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import { factsAndNames } from '@noemata/sql/compile/expression_facts.ts';
import type { ViewBindingSpec, ViewSpec, ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import { viewBinding, withEntry } from '@noemata/sql/compile/view_spec.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';
import { type ViewExpressionScalarNode, prepareScalars } from '../view/model/view_scalar_node.ts';
import { scalarExpressionNode } from '../view/model/parameterized_view_node.ts';
import type {
  ParameterizedViewRelationNode,
  ViewBinding,
  ParameterizedViewNode,
} from '../view/model/parameterized_view_node.ts';
import { viewRelation } from './lower_view_relation.ts';
import { LazyTableSpecs } from './lazy_table_specs.ts';

/**
 * Builds a context-free spec for a lowered view without its route scope.
 * Parses scalar expressions, and builds each table's spec the first time a
 * compile reads the table: parses its WHERE clause and classifies its scalars
 * as row scalars or aggregates.
 */
export function buildViewSpec(
  view: ParameterizedViewNode<ViewExpressionScalarNode>,
  dialect: QueryDialect,
): ViewSpec {
  return {
    tables: new LazyTableSpecs(
      view.relations,
      (alias, binding) => tableSpec(view.cached, alias, binding, dialect),
      (name) => view.declaring(name),
    ),
    ...bindingScalars(view.cached, view.bindings, dialect),
    parameters: bindingParameters(view.bindings),
    build: view.cached,
  };
}

/** The values the `{ param }` bindings of `bindings` bind to SQL placeholders, by name. */
export function bindingParameters(
  bindings: ReadonlyMap<string, ViewBinding>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [...bindings].flatMap(([name, binding]) =>
      'param' in binding ? [[name, binding.param.value] as const] : [],
    ),
  );
}

/**
 * Returns the top-level scalar nodes in `dialect`, the names of those that
 * aggregate, and names hidden from generated `WITH` entries. A placeholder binding is a placeholder of its
 * name, which each plan binds. `build` are the builders of the view that
 * declares the bindings; a binding that holds a value of a query stays
 * uncached.
 */
export function bindingScalars(
  build: QueryBuilder,
  bindings: ReadonlyMap<string, ViewBinding>,
  dialect: QueryParser & QueryRenderer,
): Pick<ViewSpec, 'scalars' | 'aggregating' | 'hidden'> {
  const scalars = new Map<string, ViewBindingSpec>();
  const aggregating = new Set<string>();
  const hidden = new Set<string>();
  for (const [name, binding] of bindings) {
    if ('param' in binding) {
      // Param bindings live in the placeholder namespace, not the identifier
      // namespace: they bind no scalar and hide no same-named one.
      continue;
    }
    hidden.add(name);
    if ('scalar' in binding) {
      const body = scalarExpressionNode(build, binding.scalar.expression, dialect);
      const { facts, entries } = factsAndNames(body, dialect.context);
      scalars.set(name, { body, references: entries, entry: withEntry(build, name, body) });
      if (facts.aggregate) {
        aggregating.add(name);
      }
    } else if ('placeholder' in binding) {
      scalars.set(
        name,
        viewBinding(build, name, build.placeholder(name, binding.placeholder.type), dialect),
      );
    } else {
      // A column of an external table cannot be a `WITH` scalar: ClickHouse
      // returns qualified column names when a column clashes with one.
      for (const column of binding.external.table.names) {
        hidden.add(column);
      }
    }
  }
  return { scalars, aggregating, hidden };
}

/**
 * Builds a view table spec without applying a query context. A parameterized
 * relation's scalars classify once per node. `build` are the builders of the
 * view whose compile reads the table.
 */
export function tableSpec(
  build: QueryBuilder,
  tableName: string,
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  dialect: QueryDialect,
): ViewTableSpec {
  const where =
    table.where === undefined
      ? undefined
      : QueryNodeBase.parseThrough(table.where, dialect.context);
  const prepared =
    table.preparation ?? prepareScalars(build, tableName, table.scalars, dialect, undefined);
  const relation = viewRelation(table.viewRelation);
  const { declaredColumns } = table.viewRelation;
  return {
    ...tableIdentifiers(build, tableName, table.table),
    ...(relation !== undefined ? { relation } : {}),
    ...(declaredColumns !== undefined ? { declaredColumns } : {}),
    ...(where !== undefined ? { where } : {}),
    ...prepared.result,
  };
}
