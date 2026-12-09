import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { PROCESS_HOST } from '@noemata/std/process_host.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { and } from '@noemata/sql/compile/narrowing.ts';
import { bindPlaceholders, recordValues } from '@noemata/sql/compile/placeholder_values.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryLogicalType,
  type CachedQuery,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import type { Table } from '@noemata/table/table.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { PreparedTableScalars } from '@noemata/sql/compile/table_scalars.ts';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { TableSpecs } from '../../db/table_specs.ts';
import type { TableSchema } from '../../db/table_schema.ts';
import type { LevelScalars } from '../../db/level_scalars.ts';
import {
  boundScopePredicates,
  HOST_FRAME_ID,
  UNSCOPED,
  type ViewScope,
  type ViewInvocationValues,
} from './view_scope.ts';
import {
  placeholderScalars,
  prepareScalars,
  ViewExpressionScalarNode,
  ViewMeasureScalarNode,
  type ViewScalarNode,
  holdsMeasure,
} from './view_scalar_node.ts';
import type { ViewNode } from './view_node.ts';
import {
  mergedScalars,
  type ViewRelationNode,
  type ViewRelationTimeseries,
} from './view_relation_node.ts';

/**
 * A string a view or a query context binds to the SQL placeholder of the
 * binding's name. The placeholder's own `{name:Type}` in the SQL governs how
 * the dialect coerces it. A route binds its params through its
 * `ViewInvocationNode` instead.
 */
interface ViewParamBinding {
  value: string;
}

/**
 * A scalar whose value each plan binds as the parameter of the binding's
 * name, such as the host frame id a route binds. The scalar is a placeholder
 * of `type` in the plan's dialect.
 */
interface ViewPlaceholderBinding {
  title: string;
  type: QueryLogicalType;
}

/** A scalar a parameterized view or a query context binds by name. */
interface ViewBindingScalar {
  title: string;
  /** SQL text or a query node composed by the engine. */
  expression: QueryValueExpressionText | QueryExpressionNode;
}

/**
 * The expression of a {@link ViewBindingScalar}, parsed for `parser`. `build`
 * are the builders of the view that declares the binding, whose table keeps
 * the reading of the text.
 */
export function scalarExpressionNode(
  build: QueryBuilder,
  expression: ViewBindingScalar['expression'],
  parser: QueryParser,
): QueryExpressionNode {
  return typeof expression === 'string'
    ? parser.parseExpressionOrRaw(build, expression)
    : QueryNodeBase.parseThrough(expression, parser.context);
}

/**
 * A top-level binding of a parameterized view or a query context: a scalar (CSE),
 * a scalar the plan binds as a parameter, an external (inline-data) table, or
 * a value for a SQL placeholder.
 */
export type ViewBinding =
  | { scalar: ViewBindingScalar }
  | { placeholder: ViewPlaceholderBinding }
  | { external: { table: Table } }
  | { param: ViewParamBinding };

/** The values of a parameterized relation that binds no placeholder value. */
const NO_VALUES: Readonly<Record<string, unknown>> = {};

/** The route predicates of a parameterized relation without any. */
const NO_PREDICATES: readonly QueryExpressionNode[] = [];

/** The empty alias list returned when no table declares a scalar. */
const NO_ALIASES: readonly string[] = [];

/** `where` parsed for `parser` with each of `predicates` ANDed after it, with `build`. */
function scopedPredicate(
  build: QueryBuilder,
  where: QueryExpressionNode | undefined,
  predicates: readonly QueryExpressionNode[],
  parser: QueryParser,
): QueryExpressionNode | undefined {
  let scoped = where === undefined ? undefined : QueryNodeBase.parseThrough(where, parser.context);
  for (const predicate of predicates) {
    scoped = and(build, scoped, QueryNodeBase.parseThrough(predicate, parser.context));
  }
  return scoped;
}

/**
 * The scalars of `scalars` that differ from `declared`, when each is an
 * expression in place of no measure and every declared name remains;
 * otherwise `undefined`.
 */
function addedExpressions(
  scalars: ReadonlyMap<string, ViewScalarNode>,
  declared: ReadonlyMap<string, ViewScalarNode>,
): ReadonlyMap<string, ViewExpressionScalarNode> | undefined {
  const added = new Map<string, ViewExpressionScalarNode>();
  for (const [name, scalar] of scalars) {
    const own = declared.get(name);
    if (own === scalar) {
      continue;
    }
    if (scalar instanceof ViewMeasureScalarNode || own instanceof ViewMeasureScalarNode) {
      return undefined;
    }
    added.set(name, scalar);
  }
  for (const name of declared.keys()) {
    if (!scalars.has(name)) {
      return undefined;
    }
  }
  return added;
}

/** The host frame id and param values of `values`, which determine a bound relation. */
function boundKey(values: ViewInvocationValues): string {
  return JSON.stringify([
    values.hostFrameId,
    Object.entries(values.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ]);
}

/** The view relation and the scope a parameterized relation is built from. */
export interface ParameterizedViewRelationBody {
  readonly viewRelation: ViewRelationNode;
  readonly scope: ViewScope;
}

/**
 * A view relation under the scope of a route pattern. The node holds the
 * route predicates the scope adds and the relation's scalars. `TScalar` is
 * either the declared scalar type or the expression type produced by
 * {@link lower}. A parameterized view builds one node per relation (see
 * `ViewNode.parameterize`), so the facts of a node hold for every route of
 * the pattern. A resource reads the node bound to the values of its host
 * route (see {@link bound}): the same class, with the values inlined as
 * literals.
 *
 * The node that builds a relation node and keeps it disposes it: a view node
 * the relations of its parameterized views, a parameterized view the
 * relations of its lowered view, and a relation its bound relations.
 * Disposing a relation node releases its kept values, and a later read that
 * would build one throws `NodeHostDisposedError`.
 */
export class ParameterizedViewRelationNode<TScalar extends ViewScalarNode = ViewScalarNode>
  extends QueryObjectNode<'parameterized_view_relation', ParameterizedViewRelationBody>
  implements Disposable
{
  readonly name: string;
  /**
   * The route predicates that apply to this relation: a comparison of each
   * compared param's column with the param's placeholder, then the
   * `scope.where` filters. Empty for a table that opted out of auto-scoping,
   * and for a bound relation, whose {@link where} holds them.
   */
  readonly route: readonly QueryExpressionNode[];
  /** The declared scalars by name, or the scalars {@link lower} lowered them to. */
  readonly scalars: ReadonlyMap<string, TScalar>;
  /** The table's own predicate, without the route predicates; see {@link scopedWhere}. */
  readonly where: QueryExpressionNode | undefined;
  /**
   * The values the relation binds as literals, by placeholder name: the
   * values of a host route for a bound relation. Empty for the relation of a
   * parameterized view, whose placeholders each plan binds.
   */
  readonly values: Readonly<Record<string, unknown>>;
  #disposed = false;
  #scopedWhere: QueryExpressionNode | undefined | null = null;
  /** See {@link preparation}. */
  #preparation: PreparedTableScalars | undefined;
  /** See {@link driverFacts}. */
  #driverFacts: object | undefined;
  /** The cache of {@link bound}: the bound relations by {@link boundKey} of their values. */
  #bound: Map<string, ParameterizedViewRelationNode> | undefined;
  /** The specs of the relation under one dialect name; see {@link specs}. */
  #specs: { readonly dialect: SQLDialect; readonly specs: TableSpecs } | undefined;
  /** See {@link aggregateScalars}. */
  #aggregateScalars: readonly string[] | undefined;

  constructor(
    name: string,
    viewRelation: ViewRelationNode,
    scope: ViewScope,
    scalars: ReadonlyMap<string, TScalar>,
    where: QueryExpressionNode | undefined,
    route: readonly QueryExpressionNode[],
    values: Readonly<Record<string, unknown>>,
  ) {
    super('parameterized_view_relation', { viewRelation, scope });
    this.name = name;
    this.scalars = scalars;
    this.where = where;
    this.route = route;
    this.values = values;
  }

  /**
   * Passes the view relation, the scope, the route, the scalars, the
   * predicates, and each kept value that holds a node to `mark`: the
   * preparation, the driver facts, the bound relations and the specs.
   */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.viewRelation);
    mark.value(this.body.scope);
    mark.value(this.route);
    mark.value(this.scalars);
    mark.value(this.where);
    mark.value(this.#scopedWhere);
    mark.value(this.#preparation);
    mark.value(this.#driverFacts);
    mark.value(this.#bound);
    mark.value(this.#specs?.specs);
  }

  /**
   * The parameterized relation of `viewRelation` under `scope` with the view
   * relation's own scalars and predicate.
   */
  static over(
    name: string,
    viewRelation: ViewRelationNode,
    scope: ViewScope,
  ): ParameterizedViewRelationNode {
    return new ParameterizedViewRelationNode(
      name,
      viewRelation,
      scope,
      viewRelation.scalars,
      viewRelation.predicate,
      viewRelation.disableAutoScope ? NO_PREDICATES : scope.predicates,
      NO_VALUES,
    );
  }

  /** The view relation this node parameterizes. */
  get viewRelation(): ViewRelationNode {
    return this.body.viewRelation;
  }

  /** The cached builders of the view relation; see `ViewRelationNode.cached`. */
  get cached(): CachedQuery {
    return this.body.viewRelation.cached;
  }

  /** Releases the kept values of the relation and disposes its bound relations. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#scopedWhere = null;
    this.#preparation = undefined;
    this.#driverFacts = undefined;
    this.#specs = undefined;
    this.#aggregateScalars = undefined;
    const bound = this.#bound;
    this.#bound = undefined;
    if (bound !== undefined) {
      for (const relation of bound.values()) {
        relation[Symbol.dispose]();
      }
    }
  }

  /** @throws {NodeHostDisposedError} when the relation is disposed. */
  static #assertLive(node: ParameterizedViewRelationNode): void {
    if (node.#disposed) {
      throw new NodeHostDisposedError(`The relation "${node.name}" of a parameterized view`);
    }
  }

  /**
   * The facts the database driver keeps for this relation, which `create`
   * builds on the first read.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result and returns it for every later `create`. A relation is
   * resolved for one database, so one driver reads the slot and passes one
   * `create`. The relation node owns the entry, and disposing the node
   * releases it.
   * @throws {NodeHostDisposedError} for a read that would build the facts of
   *   a disposed relation.
   */
  driverFacts<T extends object>(create: () => T): T {
    if (this.#driverFacts === undefined) {
      ParameterizedViewRelationNode.#assertLive(this);
      this.#driverFacts = create();
    }
    return this.#driverFacts as T;
  }

  /**
   * The parts of this lowered relation's spec in `dialect` that every level
   * reading the table shares (see {@link TableSpecs}), which `build` builds
   * on the first read under the dialect's name (`tableSpecs`).
   *
   * This is a cache of one entry. Its key is the dialect's name, and the
   * relation node owns it. Disposing the node releases the entry.
   * @throws {NodeHostDisposedError} for a read that would build the specs of
   *   a disposed relation.
   */
  specs(
    this: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    dialect: QueryDialect,
    build: (
      relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
      dialect: QueryDialect,
    ) => TableSpecs,
  ): TableSpecs {
    const kept = this.#specs;
    if (kept !== undefined && kept.dialect === dialect.name) {
      this.recordCall('specs', true);
      return kept.specs;
    }
    this.recordCall('specs');
    ParameterizedViewRelationNode.#assertLive(this);
    const specs = build(this, dialect);
    this.#specs = { dialect: dialect.name, specs };
    return specs;
  }

  /**
   * The names of the aggregate expression scalars of the relation, such as a
   * `quantile` scalar, classified in the relation's dialect. Measures are not
   * expression scalars and are not named.
   *
   * This is a cache of one entry without a key: the node holds the first
   * result, which depends on its scalars and its dialect alone. The
   * relation node owns the cache, and disposing the node releases it.
   * @throws {NodeHostDisposedError} for a read that would classify the
   *   scalars of a disposed relation.
   */
  get aggregateScalars(): readonly string[] {
    if (this.#aggregateScalars === undefined) {
      ParameterizedViewRelationNode.#assertLive(this);
      const expressions = new Map<string, ViewExpressionScalarNode>();
      for (const [name, binding] of this.scalars) {
        if (binding instanceof ViewExpressionScalarNode) {
          expressions.set(name, binding);
        }
      }
      const { aggregates } = prepareScalars(
        this.cached,
        this.name,
        expressions,
        this.viewRelation.dialect.query,
        undefined,
      ).result;
      this.#aggregateScalars = Object.freeze([...aggregates.keys()]);
    }
    return this.#aggregateScalars;
  }

  /** The view relation, the scope, and what the node binds or adds to them. */
  protected override keyContent(): unknown {
    const { name, viewRelation, scope, scalars, where, route, values } = this;
    return [name, viewRelation, scope, scalars, where, route, values];
  }

  get scope(): ViewScope {
    return this.body.scope;
  }

  /** The physical table at the root of the view relation's chain. */
  get table(): string {
    return this.viewRelation.table;
  }

  /** The tagged `from` the view relation reads, with the physical source at its root. */
  get relation(): ViewTaggedQuery | undefined {
    return this.viewRelation.relation;
  }

  /**
   * Whether auto-scoping adds route predicates to a physical table. The
   * relation must have a route param and no tagged `from` source, which may
   * expose columns different from those of a physical table.
   */
  get comparesRouteColumns(): boolean {
    return (
      this.route.length > 0 &&
      this.relation === undefined &&
      Object.keys(this.scope.params).length > 0
    );
  }

  /**
   * Whether any route param column is absent from both the relation's scalars
   * and the physical table according to `readsColumn`. Returns `false` when
   * the relation does not compare route columns.
   */
  lacksRouteColumn(readsColumn: (column: string) => boolean): boolean {
    if (!this.comparesRouteColumns) {
      return false;
    }
    return Object.values(this.scope.params).some(
      ({ column }) => !this.scalars.has(column) && !readsColumn(column),
    );
  }

  get timestamp(): QueryExpressionNode | undefined {
    return this.viewRelation.timestamp;
  }

  get timeseries(): ViewRelationTimeseries | undefined {
    return this.viewRelation.timeseries;
  }

  /** This relation with `scalars` in place of its own. */
  withScalars<S extends ViewScalarNode>(
    scalars: ReadonlyMap<string, S>,
  ): ParameterizedViewRelationNode<S> {
    return new ParameterizedViewRelationNode(
      this.name,
      this.viewRelation,
      this.scope,
      scalars,
      this.where,
      this.route,
      this.values,
    );
  }

  /** This relation with `added` added to its scalars; a scalar of a name it holds is replaced. */
  extend(added: ReadonlyMap<string, TScalar>): ParameterizedViewRelationNode<TScalar> {
    return this.withScalars(mergedScalars(this.scalars, added));
  }

  /**
   * This relation with each measure lowered by the measure lowering of its
   * view relation's dialect. A node that holds its view relation's scalars
   * reads the view relation's lowered scalars, and scalars that only add or
   * replace expression scalars, such as those of a bound relation, add to
   * them. Other scalars are lowered in full on each call.
   */
  lower(): ParameterizedViewRelationNode<ViewExpressionScalarNode> {
    this.recordCall('lower');
    const { viewRelation } = this;
    const declared = viewRelation.scalars;
    if (this.scalars === declared) {
      return this.withScalars(viewRelation.lower());
    }
    const added = addedExpressions(this.scalars, declared);
    return this.withScalars(
      added === undefined
        ? viewRelation.dialect.measures(this, this.scalars)
        : mergedScalars(viewRelation.lower(), added),
    );
  }

  /**
   * The classification of this lowered relation's scalars. A node that holds
   * its view relation's lowered scalars reads the view relation's
   * classification, and any other classifies what it adds to or changes in
   * them. Throws for a node whose scalars hold a measure.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on its scalars and its view relation alone.
   * The relation node owns it, and disposing the node releases it.
   * @throws {NodeHostDisposedError} for a read that would build the
   *   classification of a disposed relation.
   */
  get preparation(): PreparedTableScalars {
    this.recordCall('preparation', this.#preparation !== undefined);
    if (this.#preparation === undefined) {
      ParameterizedViewRelationNode.#assertLive(this);
      const { viewRelation } = this;
      const scalars = this.scalars as ReadonlyMap<string, ViewScalarNode>;
      if (scalars === viewRelation.lower()) {
        this.#preparation = viewRelation.preparation();
      } else {
        if (holdsMeasure(scalars)) {
          throw new Error(`The scalars of the table "${this.name}" are not lowered.`);
        }
        this.#preparation = prepareScalars(
          this.cached,
          this.name,
          scalars as ReadonlyMap<string, ViewExpressionScalarNode>,
          viewRelation.dialect.query,
          viewRelation.preparation(),
        );
      }
    }
    return this.#preparation;
  }

  /**
   * Returns this relation with `values` applied to matching placeholders in
   * its predicate, route predicates, and expression scalars. Use this when a
   * resource proposal reads a query table with the plan's values.
   */
  withValues(values: Readonly<Record<string, unknown>>): ParameterizedViewRelationNode<TScalar> {
    return new ParameterizedViewRelationNode(
      this.name,
      this.viewRelation,
      this.scope,
      this.scalars,
      this.where,
      this.route,
      values,
    );
  }

  /**
   * The table's predicate with the route predicates ANDed after it, parsed
   * for the table's dialect; `undefined` when neither exists.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on {@link where}, {@link route} and the
   * dialect alone. The relation node owns it, and disposing the node
   * releases it.
   * @throws {NodeHostDisposedError} for a read that would build the
   *   predicate of a disposed relation.
   */
  get scopedWhere(): QueryExpressionNode | undefined {
    if (this.#scopedWhere === null) {
      ParameterizedViewRelationNode.#assertLive(this);
      this.#scopedWhere = scopedPredicate(
        this.cached,
        this.where,
        this.route,
        this.viewRelation.dialect.query,
      );
    }
    return this.#scopedWhere;
  }

  /**
   * `node`, parsed for the table's dialect, with each placeholder whose name
   * {@link values} binds replaced by the literal of its value. A placeholder
   * without a value stays.
   */
  bind(node: QueryExpressionNode): QueryExpressionNode {
    const dialect = this.viewRelation.dialect.query;
    return bindPlaceholders(node.parse(dialect.context), recordValues(this.values), dialect);
  }

  /**
   * Returns this relation with one route's values bound as literals for a
   * resource declared under that route. The route predicates compare their
   * columns with string literals and are ANDed with the table predicate in
   * {@link where}. Matching placeholders in the predicate and expression
   * scalars are replaced with literals. `_host_frame_id` becomes a string
   * scalar containing the host frame id.
   *
   * The bound relations are kept in a cache. Its key is the host frame id
   * and the param values, so the resources of one host route share one bound
   * relation and its facts. Its size is the number of concrete routes of the
   * pattern that host a resources file, and the relation node owns it. The
   * bound relations are disposed with the relation node.
   * @throws {NodeHostDisposedError} for a read that would build the bound
   *   relation of a disposed relation.
   */
  bound(
    this: ParameterizedViewRelationNode,
    values: ViewInvocationValues,
  ): ParameterizedViewRelationNode {
    const key = boundKey(values);
    let relation = this.#bound?.get(key);
    if (relation === undefined) {
      ParameterizedViewRelationNode.#assertLive(this);
      relation = ParameterizedViewRelationNode.#bind(this, values);
      (this.#bound ??= new Map()).set(key, relation);
    }
    return relation;
  }

  /** `relation` with the param values of a route. */
  static #bind(
    relation: ParameterizedViewRelationNode,
    values: ViewInvocationValues,
  ): ParameterizedViewRelationNode {
    const dialect = relation.viewRelation.dialect.query;
    const valued = relation.withValues({ ...values.params, [HOST_FRAME_ID]: values.hostFrameId });
    const predicates =
      relation.route.length === 0
        ? NO_PREDICATES
        : boundScopePredicates(relation.cached, relation.scope, values);
    const where = scopedPredicate(relation.cached, relation.where, predicates, dialect);
    const scalars = new Map<string, ViewScalarNode>(relation.scalars);
    for (const name of placeholderScalars(relation.scalars)) {
      const scalar = relation.scalars.get(name) as ViewExpressionScalarNode;
      scalars.set(name, scalar.withExpression(valued.bind(scalar.input.body)));
    }
    if (!relation.scalars.has(HOST_FRAME_ID)) {
      scalars.set(
        HOST_FRAME_ID,
        new ViewExpressionScalarNode(
          { title: 'Host frame', expression: q.uncached.string(values.hostFrameId) },
          dialect,
        ),
      );
    }
    return new ParameterizedViewRelationNode(
      relation.name,
      relation.viewRelation,
      relation.scope,
      scalars,
      where === undefined ? undefined : valued.bind(where),
      NO_PREDICATES,
      valued.values,
    );
  }
}

/** The relations, ancestors, bindings, and scope of a parameterized view. */
export interface ParameterizedViewBody<TScalar extends ViewScalarNode> {
  readonly relations: ReadonlyMap<string, ParameterizedViewRelationNode<TScalar>>;
  /** See {@link ViewNode.ancestors}. */
  readonly ancestors: ReadonlyMap<string, readonly string[]>;
  readonly bindings: ReadonlyMap<string, ViewBinding>;
  /**
   * Route parameters and filters used to scope this view. View specs add each
   * relation's {@link ParameterizedViewRelationNode.route} predicates to it.
   */
  readonly scope: ViewScope;
  /**
   * The view node the relations belong to; `null` for the empty view, which
   * no frame backs.
   */
  readonly view: ViewNode | null;
}

/**
 * A view under the scope of a route pattern: its relations as parameterized
 * relation nodes, its bindings, and the scope. It holds no param value: its
 * route predicates compare columns with placeholders, and a route binds the
 * values with a `ViewInvocationNode`. A view node keeps one parameterized view
 * per scope key (`ViewNode.parameterize`), so what the node keeps holds for
 * every route of every pattern with that scope.
 *
 * The node owns its kept values. Its view node disposes it, which releases
 * them, and a later read that would build one throws
 * `NodeHostDisposedError`.
 */
export class ParameterizedViewNode<TScalar extends ViewScalarNode = ViewScalarNode>
  extends QueryObjectNode<'parameterized_view', ParameterizedViewBody<TScalar>>
  implements HostedNode
{
  #disposed = false;
  #declaring: Map<string, string[]> | undefined;
  /** The view {@link lower} returned. */
  #lowered: LoweredParameterizedViewNode | undefined;
  /** The level scalars of the lowered view under one dialect name; see {@link levelScalars}. */
  #levelScalars: { readonly dialect: SQLDialect; readonly scalars: LevelScalars } | undefined;
  /** The table schemas of the lowered view under one dialect name; see {@link tableSchema}. */
  #schemas:
    { readonly dialect: SQLDialect; readonly schemas: Map<string, TableSchema> } | undefined;

  constructor(
    relations: ReadonlyMap<string, ParameterizedViewRelationNode<TScalar>>,
    ancestors: ReadonlyMap<string, readonly string[]>,
    bindings: ReadonlyMap<string, ViewBinding>,
    scope: ViewScope,
    view: ViewNode | null,
  ) {
    super('parameterized_view', { relations, ancestors, bindings, scope, view });
  }

  /**
   * Passes the relations, the bindings, the scope, the view, and each kept
   * value that holds a node to `mark`: the lowered view, the level scalars
   * and the table schemas.
   */
  override markInterned(mark: InternedMark): void {
    const { relations, bindings, scope, view } = this.body;
    mark.value(relations);
    mark.value(bindings);
    mark.value(scope);
    mark.value(view);
    mark.value(this.#lowered);
    mark.value(this.#levelScalars?.scalars);
    mark.value(this.#schemas?.schemas);
  }

  /** The relations, their ancestors, the bindings, the scope, and the view node. */
  protected override keyContent(): unknown {
    return this.body;
  }

  /**
   * The node host that owns the view: the host of its view node, and the
   * process host for the empty view.
   */
  get host(): NodeHost {
    return this.body.view?.host ?? PROCESS_HOST;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * Releases the kept values of the view, and disposes the lowered view with
   * the relation nodes that {@link lower} built for it. The relations of the
   * view itself belong to the node that built them.
   */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#declaring = undefined;
    this.#levelScalars = undefined;
    this.#schemas = undefined;
    const lowered = this.#lowered;
    this.#lowered = undefined;
    if (lowered !== undefined) {
      lowered[Symbol.dispose]();
      for (const relation of lowered.relations.values()) {
        relation[Symbol.dispose]();
      }
    }
  }

  /** @throws {NodeHostDisposedError} when the view is disposed. */
  static #assertLive(node: ParameterizedViewNode): void {
    if (node.#disposed) {
      throw new NodeHostDisposedError('A parameterized view');
    }
  }

  get relations(): ReadonlyMap<string, ParameterizedViewRelationNode<TScalar>> {
    return this.body.relations;
  }

  /** See {@link ParameterizedViewBody.ancestors}. */
  get ancestors(): ReadonlyMap<string, readonly string[]> {
    return this.body.ancestors;
  }

  get bindings(): ReadonlyMap<string, ViewBinding> {
    return this.body.bindings;
  }

  /** See {@link ParameterizedViewBody.scope}. */
  get scope(): ViewScope {
    return this.body.scope;
  }

  /** See {@link ParameterizedViewBody.view}. */
  get view(): ViewNode | null {
    return this.body.view;
  }

  /**
   * The builders of the code that compiles against the view: the cached
   * builders of the view (`ViewNode.cached`). The view without a frame has no
   * store, and a compile against it builds from the content of a page or a
   * run, so its builders are `q.uncached`, which store nothing. The text
   * of a context filter is parsed once per compile on every view
   * (`LevelFilters`).
   */
  get cached(): CachedQuery {
    return this.body.view === null ? q.uncached : this.body.view.cached;
  }

  /**
   * The deployment settings of the view node; `null` when the node's files
   * have no settings file, and for the empty view. The connection's values
   * then apply.
   */
  get settings(): DeploymentSettings | null {
    return this.body.view?.settings ?? null;
  }

  /**
   * The aliases of the tables that declare a scalar named `name`, row-level
   * or aggregate, in table order.
   *
   * The index of every scalar name is a kept value of one entry without a
   * key: the node builds it on the first call from its relations alone. The
   * parameterized view owns it, and disposing the view releases it.
   * @throws {NodeHostDisposedError} for a read that would build the index of
   *   a disposed view.
   */
  declaring(name: string): readonly string[] {
    if (this.#declaring === undefined) {
      ParameterizedViewNode.#assertLive(this);
      const index = new Map<string, string[]>();
      this.relations.forEach((table, alias) => {
        table.scalars.forEach((_scalar, name) => {
          const aliases = index.get(name);
          if (aliases === undefined) {
            index.set(name, [alias]);
          } else {
            aliases.push(alias);
          }
        });
      });
      this.#declaring = index;
    }
    return this.#declaring.get(name) ?? NO_ALIASES;
  }

  /**
   * The scalar named `name` of the last table in view order that declares it,
   * read through the {@link declaring} index.
   */
  declaredScalar(name: string): TScalar | undefined {
    const aliases = this.declaring(name);
    if (aliases.length === 0) {
      return undefined;
    }
    return this.relations.get(aliases[aliases.length - 1]!)!.scalars.get(name);
  }

  /**
   * This view with each table's measures lowered to the scalar expressions
   * that read them: what every compile pass after the engine's front door
   * reads.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on its relations alone. The parameterized
   * view owns the lowered view and its relation nodes, and disposes them
   * with itself.
   * @throws {NodeHostDisposedError} for a read that would lower a disposed
   *   view.
   */
  lower(): LoweredParameterizedViewNode {
    this.recordCall('lower', this.#lowered !== undefined);
    if (this.#lowered === undefined) {
      ParameterizedViewNode.#assertLive(this);
      const tables = new Map<string, ParameterizedViewRelationNode<ViewExpressionScalarNode>>();
      for (const [name, table] of this.relations) {
        tables.set(name, table.lower());
      }
      this.#lowered = this.withRelations(tables);
    }
    return this.#lowered;
  }

  /**
   * The scalars and hidden names of the levels over this lowered view in
   * `dialect` (see {@link LevelScalars}), which `build` builds on the first
   * read under the dialect's name (`levelScalars`).
   *
   * This is a cache of one entry. Its key is the dialect's name, and the
   * parameterized view owns it. Disposing the view releases the entry.
   * @throws {NodeHostDisposedError} for a read that would build the entry of
   *   a disposed view.
   */
  levelScalars(
    this: LoweredParameterizedViewNode,
    dialect: QueryDialect,
    build: (view: LoweredParameterizedViewNode, dialect: QueryDialect) => LevelScalars,
  ): LevelScalars {
    const kept = this.#levelScalars;
    if (kept !== undefined && kept.dialect === dialect.name) {
      this.recordCall('levelScalars', true);
      return kept.scalars;
    }
    this.recordCall('levelScalars');
    ParameterizedViewNode.#assertLive(this);
    const scalars = build(this, dialect);
    this.#levelScalars = { dialect: dialect.name, scalars };
    return scalars;
  }

  /**
   * The schema of `table` in this lowered view for `dialect`, which `build`
   * creates on the first read of the table under the dialect's name
   * (`tableSchemaShapeOf`, `tableSchemaQueryOf`).
   *
   * This is a cache. Its key is the table name under one dialect name, and
   * another dialect name replaces the entries. Its size is the number of
   * table names the view is asked for, including a physical table the empty
   * view reads as written. The parameterized view owns it, and disposing the
   * view releases the entries.
   * @throws {NodeHostDisposedError} for a read that would build the schema
   *   of a disposed view.
   */
  tableSchema(
    this: LoweredParameterizedViewNode,
    dialect: QueryDialect,
    table: string,
    build: (
      view: LoweredParameterizedViewNode,
      dialect: QueryDialect,
      table: string,
    ) => TableSchema,
  ): TableSchema {
    let kept = this.#schemas;
    if (kept === undefined || kept.dialect !== dialect.name) {
      // A disposed view holds no schemas, so every read of one arrives here.
      ParameterizedViewNode.#assertLive(this);
      kept = this.#schemas = { dialect: dialect.name, schemas: new Map() };
    }
    let schema = kept.schemas.get(table);
    this.recordCall('tableSchema', schema !== undefined);
    if (schema === undefined) {
      schema = build(this, dialect, table);
      kept.schemas.set(table, schema);
    }
    return schema;
  }

  /** This view with `tables` in place of its own. */
  withRelations<S extends ViewScalarNode>(
    tables: ReadonlyMap<string, ParameterizedViewRelationNode<S>>,
  ): ParameterizedViewNode<S> {
    return new ParameterizedViewNode(tables, this.ancestors, this.bindings, this.scope, this.view);
  }

  /** This view with `bindings` in place of its own. */
  withBindings(bindings: ReadonlyMap<string, ViewBinding>): ParameterizedViewNode<TScalar> {
    return new ParameterizedViewNode(
      this.relations,
      this.ancestors,
      bindings,
      this.scope,
      this.view,
    );
  }
}

/** A view whose measures are lowered to expression scalars ({@link ParameterizedViewNode.lower}). */
export type LoweredParameterizedViewNode = ParameterizedViewNode<ViewExpressionScalarNode>;

/** The parameterized view with no relations and no bindings. */
const EMPTY_VIEW = new ParameterizedViewNode(new Map(), new Map(), new Map(), UNSCOPED, null);

/**
 * The {@link ParameterizedViewNode} with no relations and no bindings. A
 * reader that requires a view where no frame is in scope uses it. Autocomplete
 * for a notebook cell without a frame is one: the cell completes against the
 * physical table its own `from` names, because the query compiler reads
 * `SELECT * FROM t` for a table the view does not describe.
 */
export function emptyParameterizedView(): ParameterizedViewNode {
  return EMPTY_VIEW;
}
