import castArray from 'lodash-es/castArray.js';
import uniqWith from 'lodash-es/uniqWith.js';
import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { KeptByOtherDialectError } from '@noemata/sql/kept_by_other_dialect_error.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type {
  AnyQueryExpression,
  AnyQueryInputValue,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type {
  DynamicQueryGroupByItem,
  QueryGroupingSetsClause,
} from '@noemata/sql/structured_query.ts';
import {
  isQueryGroupingSetsClause,
  queryGroupingSetsEntries,
} from '@noemata/sql/structured_query.ts';
import { isGroupByDimensionEqual } from '@noemata/sql/structured_query_to_node.ts';
import type { Resolution, ResolutionOrNone } from '@noemata/std/resolution.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import type { QueryLevelOptions } from '../../../../db/query_level_context.ts';
import {
  AuthoredLowerings,
  lowerQueryExpression,
  resolveBoundSlot,
  resolveResolutionSlot,
  resolveTransformSlot,
  type LevelGroupBy,
  type LevelOrderBy,
  type LoweredQuery,
  type LoweringForms,
  type QueryAmbientContext,
  type QueryExpressionType,
  type StructuredLevelValue,
  type StructuredQueryForm,
} from './lower_query_expression.ts';
import {
  composedQueryInput,
  queryDefinitionExpression,
  queryDefinitionLowerings,
  queryDefinitionWalk,
} from './query_definition_lowering.ts';
import type {
  QueryDefinitionNode,
  QueryOrigin,
  StructuredQueryDefinitionType,
} from './query_definition_node.ts';
import { queryDefinitionFamily } from './query_definitions.ts';
import { TimeseriesResolutionNoneError } from './query_errors.ts';
import {
  walkQueryExpressions,
  walkSubstitutedQuery,
  type FromRelation,
  type WalkQueryExpressionsResult,
} from './resolve_query_expressions.ts';
import { StructuredQueryNode } from './structured_query_node.ts';

/**
 * The query that a pipeline runs for a query expression `{ [type]: input }`.
 * The constructor decides once what the node reads from its {@link QueryOrigin}:
 * - `{ definition }`: the node runs the definition's expression and reads the
 *   definition's walk and lowerings. The definition of a document fragment
 *   keeps this node (see {@link definitionQueryNode}).
 * - `{ shape }`: a block builds a node for each relation it reads, over the
 *   definition that its module holds as a shape. The node keeps its own walk
 *   and reads the shape's lowerings.
 * - `null`: the node keeps its own walk and lowerings, as for a query with
 *   substituted relations, a step of a paired query, and an expression that
 *   no document defines.
 *
 * The static members are the rules a level of the class's expression types
 * follows, for the root level and for every nested level of those types.
 */
export abstract class AuthoredStructuredQueryNode extends StructuredQueryNode<
  AnyQueryExpression,
  AnyQueryExpression
> {
  /** The definition whose walk the node reads, or `null` for a node that walks its own body. */
  readonly #walked: QueryDefinitionNode | null;
  /** The definition or shape whose lowerings the node reads, or `null` for a node that keeps its own. */
  readonly #lowered: QueryDefinitionNode | null;
  #walk: WalkQueryExpressionsResult | undefined;
  /** The lowerings of the skeleton of {@link walk}, for a node that keeps its own. */
  #lowerings: AuthoredLowerings | undefined;

  constructor(type: QueryExpressionType, input: AnyQueryInputValue, origin: QueryOrigin | null) {
    const definition = origin !== null && 'definition' in origin ? origin.definition : null;
    super(
      'structured_query',
      definition === null
        ? ({ [type]: input } as AnyQueryExpression)
        : queryDefinitionExpression(definition),
    );
    this.#walked = definition;
    this.#lowered = origin === null ? null : 'shape' in origin ? origin.shape : origin.definition;
  }

  /**
   * Passes the definition nodes the query reads and its own kept lowerings
   * to `mark`. The body and the walk are authored data.
   */
  override markInterned(mark: InternedMark): void {
    mark.value(this.#walked);
    mark.value(this.#lowered);
    this.#lowerings?.markInterned(mark);
  }

  /** The embedded sub-expressions and reconstruction of the query expression. */
  get walk(): WalkQueryExpressionsResult {
    return (this.#walk ??=
      this.#walked === null ? walkQueryExpressions(this.body) : queryDefinitionWalk(this.#walked));
  }

  lower(
    reconstructed: AnyQueryExpression,
    ambient: QueryAmbientContext,
    dialect: QueryDialect,
  ): LoweredQuery {
    const forms = loweringForms(dialect);
    return lowerQueryExpression(reconstructed, ambient, forms, () =>
      this.#lowered === null
        ? AuthoredStructuredQueryNode.#ownLowerings(this, forms)
        : queryDefinitionLowerings(this.#lowered, forms),
    );
  }

  withFromRelations(relations: ReadonlyMap<string, FromRelation>): AuthoredStructuredQueryNode {
    const { value } = fromExternalVariant(this.walk.withFromRelations(relations));
    const node = this.withInput(value as AnyQueryInputValue);
    node.#walk = walkSubstitutedQuery(node.body, this.walk);
    return node;
  }

  /** Rebuilds this node with `input` and the same query tag, without an origin. */
  protected abstract withInput(input: AnyQueryInputValue): AuthoredStructuredQueryNode;

  /**
   * The lowerings of the skeleton that every reconstruction of the query of
   * `node` shares, kept on the node.
   *
   * @throws KeptByOtherDialectError when the node keeps lowerings built in another dialect.
   */
  static #ownLowerings(node: AuthoredStructuredQueryNode, forms: LoweringForms): AuthoredLowerings {
    const kept = node.#lowerings;
    if (kept !== undefined && kept.dialect !== forms.dialect.name) {
      throw new KeptByOtherDialectError(kept.dialect, forms.dialect.name);
    }
    node.recordCall('lowerings', kept !== undefined);
    // A render or a run builds the node, so no table stores the nodes of its lowerings.
    return (
      kept ??
      (node.#lowerings = new AuthoredLowerings(node.body, node.walk.skeleton, forms, q.uncached))
    );
  }

  /** Whether a level of this form resolves its own window against `now`. */
  static readonly readsOwnWindow: boolean = false;

  /** The `resolution` and `timerange.transform` of a level, resolved to plain values. */
  static levelOptions(value: StructuredLevelValue, _now: number): QueryLevelOptions {
    const options: QueryLevelOptions = {};
    const resolution = this.levelResolution(resolveResolutionSlot(value.resolution));
    if (resolution !== undefined) {
      options.resolution = resolution;
    }
    const transform = resolveTransformSlot(value.timerange?.transform);
    if (transform !== undefined) {
      options.transform = transform;
    }
    return options;
  }

  /**
   * The resolution a level buckets by. `'none'` means "explicit no
   * bucketing", which leaves `resolution` unset, as omitting it would.
   */
  protected static levelResolution(
    requested: ResolutionOrNone | undefined,
  ): Resolution | undefined {
    return requested === 'none' ? undefined : requested;
  }

  /** The `group_by` of a level whose authored `group_by` is `groupBy`. */
  static groupBy(groupBy: LevelGroupBy | undefined): LevelGroupBy | undefined {
    return groupBy;
  }

  /** See {@link StructuredQueryForm.rootOrderBy}. */
  static readonly rootOrderBy: LevelOrderBy | undefined = undefined;

  static override is(value: unknown): value is AuthoredStructuredQueryNode {
    return value instanceof AuthoredStructuredQueryNode;
  }
}

/**
 * `@expr/query` and `@expr/range_query`: each level takes the window of its
 * enclosing scope. A `range_query` level requires one.
 */
export class StructuredRangeQueryNode extends AuthoredStructuredQueryNode {
  constructor(
    type: '@expr/query' | '@expr/range_query',
    input: AnyQueryInputValue,
    origin: QueryOrigin | null,
  ) {
    super(type, input, origin);
  }

  protected withInput(input: AnyQueryInputValue): StructuredRangeQueryNode {
    return new StructuredRangeQueryNode(
      fromExternalVariant(this.body).type as '@expr/query' | '@expr/range_query',
      input,
      null,
    );
  }
}

/**
 * `@expr/timeseries_query`: a range query grouped by `_time_bucket` first,
 * which rejects `resolution: 'none'`.
 */
export class StructuredTimeseriesQueryNode extends AuthoredStructuredQueryNode {
  constructor(input: AnyQueryInputValue, origin: QueryOrigin | null) {
    super('@expr/timeseries_query', input, origin);
  }

  protected withInput(input: AnyQueryInputValue): StructuredTimeseriesQueryNode {
    return new StructuredTimeseriesQueryNode(input, null);
  }

  /**
   * `_time_bucket`, so the database returns the rows in the order of the
   * bucket grid.
   */
  static override readonly rootOrderBy: LevelOrderBy = TIME_BUCKET;

  /** A timeseries is defined by its buckets, so `'none'` is rejected. */
  protected static override levelResolution(
    requested: ResolutionOrNone | undefined,
  ): Resolution | undefined {
    if (requested === 'none') {
      throw new TimeseriesResolutionNoneError();
    }
    return requested;
  }

  /**
   * `groupBy` with `_time_bucket` prepended, idempotently, so an authored
   * `group_by` keeps its own dimensions beneath the bucket. A pre-built node
   * dimension has no text to compare and passes through verbatim; only the
   * value-expression dimensions are deduped. A grouping-sets `group_by` is
   * bucketed per set, so every row carries a bucket, and keeps its authored
   * form (positional array-of-arrays, or named map).
   */
  static override groupBy(groupBy: LevelGroupBy | undefined): LevelGroupBy {
    if (groupBy !== undefined && isQueryGroupingSetsClause(groupBy)) {
      const rebuiltEntries = queryGroupingSetsEntries(
        groupBy as QueryGroupingSetsClause<DynamicQueryGroupByItem<never, QueryExpressionNode>>,
      ).map(
        ([key, dims]) =>
          [key, prependTimeBucket(dims)] as [
            string,
            Array<DynamicQueryGroupByItem<never, QueryExpressionNode>>,
          ],
      );
      const form = Array.isArray(groupBy.grouping_sets)
        ? rebuiltEntries.map(([, dims]) => dims)
        : Object.fromEntries(rebuiltEntries);
      return { grouping_sets: form } as QueryGroupingSetsClause<
        DynamicQueryGroupByItem<never, QueryExpressionNode>
      >;
    }
    const flat: Array<DynamicQueryGroupByItem<never, QueryExpressionNode>> =
      groupBy === undefined ? [] : castArray(groupBy);
    return prependTimeBucket(flat);
  }
}

/** One set's dimensions with `_time_bucket` at the head, idempotently. */
function prependTimeBucket(
  dims: Array<DynamicQueryGroupByItem<never, QueryExpressionNode>>,
): Array<DynamicQueryGroupByItem<never, QueryExpressionNode>> {
  return uniqWith([TIME_BUCKET, ...dims], isGroupByDimensionEqual);
}

/**
 * `@expr/unbound_query`: each level reads its own window from `timerange`
 * instead of its enclosing scope's.
 */
export class StructuredUnboundQueryNode extends AuthoredStructuredQueryNode {
  constructor(input: AnyQueryInputValue, origin: QueryOrigin | null) {
    super('@expr/unbound_query', input, origin);
  }

  protected withInput(input: AnyQueryInputValue): StructuredUnboundQueryNode {
    return new StructuredUnboundQueryNode(input, null);
  }

  static override readonly readsOwnWindow: boolean = true;

  /**
   * The options of an unbound level: its window from `timerange`, whose
   * `start` sets the window and whose `end` defaults to `now`. Each bound (a
   * unix-ms number, a date-math or ISO string, or a `{ value, unit }`
   * interval) resolves to absolute milliseconds against `now`. A `timerange`
   * that holds only a `transform` leaves the window unset.
   */
  static override levelOptions(value: StructuredLevelValue, now: number): QueryLevelOptions {
    const options = super.levelOptions(value, now);
    const timerange = (value as { timerange?: { start?: unknown; end?: unknown } }).timerange;
    if (timerange?.start !== undefined) {
      options.window = {
        start: resolveBoundSlot(timerange.start, now),
        end: timerange.end !== undefined ? resolveBoundSlot(timerange.end, now) : now,
      };
    }
    return options;
  }
}

/** The class whose static members are the rules of a level of `type`. */
export function structuredQueryForm(type: QueryExpressionType): StructuredQueryForm {
  switch (type) {
    case '@expr/query':
    case '@expr/range_query':
      return StructuredRangeQueryNode;
    case '@expr/timeseries_query':
      return StructuredTimeseriesQueryNode;
    case '@expr/unbound_query':
      return StructuredUnboundQueryNode;
  }
}

/** The forms of the query expression types, for lowering in `dialect`. */
export function loweringForms(dialect: QueryDialect): LoweringForms {
  return { dialect, form: structuredQueryForm };
}

/** A new node of the class of `type` for the expression `{ [type]: input }` and `origin`. */
export function structuredQueryNode(
  type: QueryExpressionType,
  input: AnyQueryInputValue,
  origin: QueryOrigin | null,
): AuthoredStructuredQueryNode {
  switch (type) {
    case '@expr/query':
    case '@expr/range_query':
      return new StructuredRangeQueryNode(type, input, origin);
    case '@expr/timeseries_query':
      return new StructuredTimeseriesQueryNode(input, origin);
    case '@expr/unbound_query':
      return new StructuredUnboundQueryNode(input, origin);
  }
}

/**
 * A new node for the query that the expression `{ [type]: input }` runs, for
 * an input that no document defines. The caller keeps the node with `input`.
 */
export function authoredQueryNode(
  type: StructuredQueryDefinitionType,
  input: unknown,
): AuthoredStructuredQueryNode {
  const family = queryDefinitionFamily(type);
  return family === 'query'
    ? structuredQueryNode(type as QueryExpressionType, input as AnyQueryInputValue, null)
    : new StructuredUnboundQueryNode(composedQueryInput(family, input), null);
}

function buildDefinitionQuery(definition: QueryDefinitionNode): AuthoredStructuredQueryNode {
  const { type, value } = fromExternalVariant(queryDefinitionExpression(definition));
  return structuredQueryNode(type, value, { definition });
}

/**
 * The node that runs the query expression of `definition` and reads the
 * definition's walk and lowerings. The definition keeps the node, so every
 * expression instance over one fragment runs the same node.
 */
export function definitionQueryNode(definition: QueryDefinitionNode): AuthoredStructuredQueryNode {
  return definition.query(buildDefinitionQuery);
}
