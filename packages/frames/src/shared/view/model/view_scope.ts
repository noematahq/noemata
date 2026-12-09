import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';
import { valueKey } from '@noemata/sql/query_node_key.ts';
import type {
  FrameDefinition,
  FrameParam,
} from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameRouteParams } from '../../db/frame_route_params.ts';

/**
 * A frame on a route's scope chain: its definition, and the definition node
 * that holds its `scope.where` node. A frame document is one.
 */
export interface FrameScopeSource {
  readonly definition: FrameDefinition;
  readonly definitionNode: {
    readonly scopeWhere: QueryExpressionNode | undefined;
    /** The view definition, whose `params` are the route params the frame declares. */
    readonly view: { readonly params: readonly FrameParam[] };
  };
}

/** A compared route param: the view scalar or column its value is compared to. */
export interface ViewScopeParam {
  column: string;
}

/**
 * The scalar identifier of the host frame ID: an inherited route's host route
 * instance ID, or the route's own on every other route. Empty at the workspace
 * root.
 */
export const HOST_FRAME_ID = '_host_frame_id';

/**
 * The shape of a route scope: which params each auto-scoped view table
 * compares with a column, which params bind SQL placeholders only, and the
 * inherited `scope.where` filters. The shape holds no param value, so every
 * route of one pattern has the same shape.
 */
export interface ViewScopeShape {
  /** The compared route params, keyed by param name. */
  params: Readonly<Record<string, ViewScopeParam>>;
  /** The names of the params bound to SQL placeholders without a column comparison. */
  bindings: readonly string[];
  /** The `scope.where` node of each frame whose scope covers the route, root first. */
  where: readonly QueryExpressionNode[];
}

/**
 * The values one route binds into its parameterized view: the value of each param of
 * the scope, and the route's frame and host frame ids.
 */
export interface ViewInvocationValues {
  /** The value of each compared and placeholder-only param, by name. */
  params: Readonly<Record<string, string>>;
  /**
   * Frame id of the route. A shared scope keeps the `{Name}` placeholders of
   * unbound params. An unscoped view uses `''`.
   */
  frameId: string;
  /**
   * The host frame id, which is the value of {@link HOST_FRAME_ID}: the route
   * above `+` for an inherited route, and the route itself otherwise. A
   * shared scope with unbound host params cuts it at its first unbound
   * segment. The workspace root and an unscoped view use `''`.
   */
  hostFrameId: string;
}

/** The values of a view no route addresses. */
export const NO_INVOCATION_VALUES: ViewInvocationValues = {
  params: {},
  frameId: '',
  hostFrameId: '',
};

/** The string placeholder of the param `name`, whose value each plan binds. */
function placeholder(build: QueryBuilder, name: string): QueryExpressionNode {
  return build.placeholder(name, 'string');
}

/**
 * The scope of a route pattern over a view: its shape, the predicates the
 * shape adds to each auto-scoped relation, and the key of the shape. The
 * owner of the route resolution builds the scope once per route pattern with
 * {@link viewScope}. A view node holds one parameterized view for the scopes
 * with one key (`ViewNode.parameterize`).
 */
export interface ViewScope extends ViewScopeShape {
  /**
   * The predicates the scope adds to each relation without
   * `disable_auto_scope`: a comparison per compared param, then the
   * `scope.where` filters. Each comparison reads the string placeholder of
   * the param's name; the predicates hold no value, so one list serves every
   * route of the scope's shape.
   */
  readonly predicates: readonly QueryExpressionNode[];
  /** The value key of the shape. */
  readonly key: string;
}

/**
 * The predicates of `shape` for each auto-scoped relation: a comparison of
 * each compared param's column with `value(name)` for the param's name, then
 * the `scope.where` filters.
 */
function predicatesWith(
  shape: ViewScopeShape,
  value: (name: string) => QueryExpressionNode,
): QueryExpressionNode[] {
  return [
    ...Object.entries(shape.params).map(([name, { column }]) =>
      q.uncached.binary(q.uncached.ident(column), { equal: {} }, value(name)),
    ),
    ...shape.where,
  ];
}

/**
 * The scope of `shape`, with its predicates and its key. `build` are the
 * builders of the view or the store that resolves the route.
 */
export function viewScope(
  build: QueryBuilder,
  { params, bindings, where }: ViewScopeShape,
): ViewScope {
  const shape = { params, bindings, where };
  return {
    ...shape,
    predicates: predicatesWith(shape, (name) => placeholder(build, name)),
    key: valueKey(shape),
  };
}

/**
 * The predicates of `scope` with the value `values` holds for each compared
 * param as a string literal, as a resource reads them. A param without a
 * value keeps its placeholder.
 */
export function boundScopePredicates(
  build: QueryBuilder,
  scope: ViewScopeShape,
  values: ViewInvocationValues,
): readonly QueryExpressionNode[] {
  return predicatesWith(scope, (name) => {
    const value = values.params[name];
    return value === undefined ? placeholder(build, name) : q.uncached.string(value);
  });
}

/** The shape of a view no route addresses: no params and no filter. */
export const UNSCOPED = viewScope(q.cached, { params: {}, bindings: [], where: [] });

/**
 * The record a workflow view hash reads for a scope and the values of one
 * route: each compared param with its column and value, the placeholder-only
 * values, the `where` nodes, and the frame ids.
 */
export interface ViewScopeRecord {
  params: Readonly<Record<string, { column: string; value: string | undefined }>>;
  bindings: Readonly<Record<string, string | undefined>>;
  where: readonly QueryExpressionNode[];
  frameId: string;
  hostFrameId: string;
}

/** The {@link ViewScopeRecord} of `scope` under `values`. */
export function viewScopeRecord(scope: ViewScope, values: ViewInvocationValues): ViewScopeRecord {
  return {
    params: Object.fromEntries(
      Object.entries(scope.params).map(([name, { column }]) => [
        name,
        { column, value: values.params[name] },
      ]),
    ),
    bindings: Object.fromEntries(scope.bindings.map((name) => [name, values.params[name]])),
    where: scope.where,
    frameId: values.frameId,
    hostFrameId: values.hostFrameId,
  };
}

/**
 * The index of the frame, root first, from which scope applies: the last frame
 * with `scope.inherit: false`, or `0` when none sets it.
 */
export function inheritCut(definitions: readonly FrameDefinition[]): number {
  return Math.max(
    definitions.findLastIndex((definition) => definition.scope?.inherit === false),
    0,
  );
}

/** A route scope and the values one route binds into it. */
export interface BoundViewScope {
  scope: ViewScope;
  values: ViewInvocationValues;
}

/**
 * Builds a route scope from its frames (root first), its compared params,
 * extra placeholder values, and its route and host frame ids, with the values
 * of the route.
 *
 * A frame with `scope.inherit: false` cuts the scope above it: the params that
 * frames above the nearest such frame declare become placeholder values with no
 * comparison, and their `where` is dropped.
 */
export function viewScopeFor(
  build: QueryBuilder,
  frames: readonly FrameScopeSource[],
  params: FrameRouteParams,
  bindings: FrameRouteParams,
  route: { frameId: string; hostFrameId: string },
): BoundViewScope {
  return {
    scope: viewScope(build, routeScopeShape(frames, params, bindings)),
    values: invocationValuesFor(params, bindings, route),
  };
}

/**
 * The shape of the scope {@link viewScopeFor} builds, without its predicates
 * and key, for a caller that changes the shape before it builds the scope.
 */
export function routeScopeShape(
  frames: readonly FrameScopeSource[],
  params: FrameRouteParams,
  bindings: FrameRouteParams,
): ViewScopeShape {
  const definitions = frames.map((frame) => frame.definition);
  const cut = inheritCut(definitions);
  const above = new Set(
    frames
      .slice(0, cut)
      .flatMap(({ definitionNode }) => definitionNode.view.params.map((param) => param.name)),
  );
  const applied = frames.slice(cut);
  const columns = new Map(
    applied.flatMap(({ definitionNode }) =>
      definitionNode.view.params.map((param) => [param.name, param.column] as const),
    ),
  );
  const compared = Object.keys(params).filter((name) => !above.has(name));
  const placeholders = {
    ...bindings,
    ...Object.fromEntries(Object.entries(params).filter(([name]) => above.has(name))),
  };
  return {
    params: Object.fromEntries(
      compared.map((name) => [name, { column: columns.get(name) ?? name }]),
    ),
    bindings: Object.keys(placeholders),
    where: applied.flatMap(({ definitionNode }) =>
      definitionNode.scopeWhere === undefined ? [] : [definitionNode.scopeWhere],
    ),
  };
}

/**
 * The values a route binds: its param values and placeholder values, with a
 * param's value in place of a placeholder value of the same name, and its
 * frame ids.
 */
export function invocationValuesFor(
  params: FrameRouteParams,
  bindings: FrameRouteParams,
  route: { frameId: string; hostFrameId: string },
): ViewInvocationValues {
  return {
    params: { ...bindings, ...params },
    frameId: route.frameId,
    hostFrameId: route.hostFrameId,
  };
}
