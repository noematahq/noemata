import { and } from '@noemata/sql/compile/narrowing.ts';
import type { ViewSpec, ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryExpressionNode, QueryRenderContext } from '@noemata/sql/query_node.ts';
import type {
  LoweredParameterizedViewNode,
  ParameterizedViewRelationNode,
} from '../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../view/model/view_scalar_node.ts';
import { bindingParameters } from './build_view_spec.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LazyTableSpecs } from './lazy_table_specs.ts';
import type { LevelFilters } from './level_filters.ts';
import { levelScalars } from './level_scalars.ts';
import type { LevelShape } from './level_shape.ts';
import { levelValues, windowSuffix } from './level_shape.ts';
import { windowParameterName } from './window_macro.ts';
import { tableSpecs, type TableSpecs } from './table_specs.ts';

/**
 * A level's view spec without parameter values: the trees a compile of a
 * level of one shape reads.
 */
export type LevelViewSpec = Omit<ViewSpec, 'parameters'>;

/**
 * Returns the specs that a level reads for the view table `name`, the
 * lowered relation `table`, in `dialect`.
 */
export type LevelTableSpecs = (
  name: string,
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  dialect: QueryDialect,
) => TableSpecs;

/** The relation's own specs (`ParameterizedViewRelationNode.specs`), which read no stored column. */
export const OWN_TABLE_SPECS: LevelTableSpecs = (_name, table, dialect) =>
  table.specs(dialect, tableSpecs);

/**
 * The view spec of a level of `shape` over `view` in `dialect`. The spec
 * adds the shape's filters and window predicate to each table's predicate,
 * declares the window scalars of {@link levelScalars}, and reads each
 * table's scalars with the time scalars of the shape's bucket interval. A
 * table's spec is built the first time a compile reads it, from the specs
 * that `specs` returns for the table. The spec
 * holds no window, filter, or `{ param }` value: a level with placeholders
 * reads them as parameters (see {@link levelParameters}), and a level with
 * literals has no time range.
 */
export function levelSpec(
  view: LoweredParameterizedViewNode,
  shape: LevelShape,
  dialect: QueryDialect,
  specs: LevelTableSpecs,
): LevelViewSpec {
  for (const filter of shape.filters) {
    const unknown = filter.tables?.filter((table) => !view.relations.has(table)) ?? [];
    if (unknown.length > 0) {
      throw new Error(
        `Filter scoped to unknown table identifier(s) ${JSON.stringify(unknown)}; ` +
          `view defines [${[...view.relations.keys()].join(', ')}]`,
      );
    }
  }
  return {
    tables: new LazyTableSpecs(
      view.relations,
      (name, table) => levelTableSpec(name, specs(name, table, dialect), shape),
      (name) => view.declaring(name),
    ),
    ...levelScalars(view, shape, dialect),
    // A compile reads the nodes that an earlier compile of the level combined from the view's nodes.
    build: view.cached,
  };
}

/**
 * The spec of the view table `name`, whose specs are `specs`, under a level
 * of `shape`. A level with a time range and no filter on the table reads the
 * table's windowed predicate as it is; a filtered level adds its filters
 * between the table's predicate and the window predicate.
 */
function levelTableSpec(name: string, specs: TableSpecs, shape: LevelShape): ViewTableSpec {
  const { base, cached } = specs;
  const windowed = shape.bounded && 'placeholders' in shape.window;
  let where = windowed ? specs.windowedWhere : base.where;
  const filters =
    shape.filters.length === 0
      ? shape.filters
      : shape.filters.filter(
          (filter) => filter.tables === undefined || filter.tables.includes(name),
        );
  if (filters.length > 0) {
    // A conjunction that holds a filter's predicate is uncached, as the predicate is.
    where = filters.reduce<QueryExpressionNode | undefined>(
      (predicate, filter) => and(cached, predicate, filter.predicate),
      base.where,
    );
    if (windowed) {
      where = and(cached, where, specs.windowPredicate);
    }
  }
  return {
    alias: base.alias,
    table: base.table,
    physical: base.physical,
    ...(base.relation !== undefined ? { relation: base.relation } : {}),
    ...(base.declaredColumns !== undefined ? { declaredColumns: base.declaredColumns } : {}),
    ...(where !== undefined ? { where } : {}),
    ...(windowed
      ? specs.timed(shape.bucketUnit)
      : { scalars: base.scalars, aggregates: base.aggregates }),
  };
}

/** The values one level binds; see {@link levelParameters}. */
export interface LevelParameterValues {
  /** The values under the names the level spec's nodes are written with. */
  readonly read: Readonly<Record<string, unknown>>;
  /** The values under the names the compile binds them as, with the shape's suffix. */
  readonly bound: Readonly<Record<string, unknown>>;
  /**
   * The context a nested level of the shape carries: the parameter scope
   * that names its placeholders as {@link bound} does.
   */
  readonly context: QueryRenderContext;
}

/**
 * The values a level of `shape` over `view` binds under `context`: the values
 * of the view's `{ param }` bindings under their own names, and the level's
 * values (`levelValues`): the values of `filters`, the filters of `context`,
 * the bucket interval, and for a level with placeholders, the window values
 * of `context`. The compile binds a level value under its name followed by
 * the shape's suffix, and the level's context lists the names. A route's
 * values and the deployment name are not among them: the plan binds those.
 */
export function levelParameters(
  view: LoweredParameterizedViewNode,
  context: DBQueryContext,
  shape: LevelShape,
  filters: LevelFilters,
): LevelParameterValues {
  const values = levelValues(context, filters, 'literals' in shape.window);
  const bindings = bindingParameters(view.bindings);
  const suffix = windowSuffix(shape.window);
  if (suffix === '') {
    const read = Object.assign(bindings, values);
    return { read, bound: read, context: UNSUFFIXED_LEVEL };
  }
  const read = { ...bindings, ...values };
  const bound: Record<string, unknown> = bindings;
  const names = Object.keys(values);
  for (const name of names) {
    bound[windowParameterName(name, suffix)] = values[name];
  }
  return { read, bound, context: { parameters: { suffix, names } } };
}

/** The context of a nested level whose placeholders keep their names. */
const UNSUFFIXED_LEVEL: QueryRenderContext = Object.freeze({
  parameters: Object.freeze({ suffix: '', names: Object.freeze([]) }),
});
