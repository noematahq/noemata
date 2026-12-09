import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import { and } from '@noemata/sql/compile/narrowing.ts';
import type { ClassifiedTableScalars, TableScalar } from '@noemata/sql/compile/table_scalars.ts';
import { markClassifiedScalars, type ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type {
  CachedQuery,
  QueryExpressionNode,
  QueryIntervalUnit,
  QueryRelationNode,
} from '@noemata/sql/query_node.ts';
import { UTC } from '@noemata/sql/query_literals.ts';
import type { ViewExpressionScalarNode } from '../view/model/view_scalar_node.ts';
import type { ParameterizedViewRelationNode } from '../view/model/parameterized_view_node.ts';
import { TIME_BUCKET, TIMESTAMP } from './frame_runtime.ts';
import { viewRelation } from './lower_view_relation.ts';
import { TIME_BUCKET_COUNT } from './level_shape.ts';
import { windowPlaceholderMacro } from './window_macro.ts';
import type { StoredColumnSubstitution } from './resources/substitute_stored_columns.ts';

/** A table's classified scalars with its time scalars, and the interval `_time_bucket` buckets by. */
type TimedTableScalars = ClassifiedTableScalars & Pick<ViewTableSpec, 'bucket'>;

/** A new {@link TableSpecs} of `table` in `dialect`, as `ParameterizedViewRelationNode.specs` keeps it. */
export function tableSpecs(
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  dialect: QueryDialect,
): TableSpecs {
  return new TableSpecs(table, dialect, null, table.scopedWhere);
}

/**
 * The parts of a lowered parameterized relation's spec in one dialect, which every
 * level that reads the table shares: the parsed timestamp, the table's
 * predicate with the route predicates, the predicate with the window
 * predicate, its relation, and its classified scalars. A level with filters
 * adds them to the predicate, and a level with a time range reads the
 * scalars with `_ts` and `_time_bucket` (see {@link timed}).
 *
 * Specs with a {@link storedColumns} substitution read the substituted
 * scalars and predicate, and classify each scalar over its substituted
 * body, so a scalar that reads a stored column does not read the column
 * that the stored expression reads.
 *
 * `where` contains the table's route predicates, the stored-column
 * substitution's predicate, or `false` when the table lacks a route param's
 * column (`ParameterizedViewRelationNode.lacksRouteColumn`).
 */
export class TableSpecs implements InternedHolder {
  readonly timestamp: QueryExpressionNode | undefined;
  /** The spec of the table as a level without a context reads it. */
  readonly base: ViewTableSpec;
  /**
   * The predicate that limits {@link timestamp} to the window whose bounds a
   * plan binds as the `_window_start` and `_window_end` parameters, under the
   * names the level that reads it gives them (`LevelParameters`); `undefined`
   * for a table without a timestamp.
   */
  readonly windowPredicate: QueryExpressionNode | undefined;
  /**
   * The predicate of the table as a level with a time range and without
   * filters reads it: the base predicate and {@link windowPredicate}.
   */
  readonly windowedWhere: QueryExpressionNode | undefined;
  /** The substitution of stored columns the specs read, or `null` for the table's own expressions. */
  readonly storedColumns: StoredColumnSubstitution | null;
  readonly #table: ParameterizedViewRelationNode<ViewExpressionScalarNode>;
  readonly #dialect: QueryDialect;
  /** The classification of the scalars, substituted by {@link storedColumns}. */
  readonly #classified: ClassifiedTableScalars;
  /** The classified scalars with the time scalars of each bucket unit a level read. */
  readonly #timed = new Map<string, TimedTableScalars>();

  constructor(
    table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    dialect: QueryDialect,
    storedColumns: StoredColumnSubstitution | null,
    where: QueryExpressionNode | undefined,
  ) {
    this.#table = table;
    this.#dialect = dialect;
    this.storedColumns = storedColumns;
    const timestamp =
      table.timestamp === undefined
        ? undefined
        : QueryNodeBase.parseThrough(table.timestamp, dialect.context);
    this.timestamp = timestamp;
    this.#classified =
      storedColumns === null
        ? table.preparation.result
        : table.preparation.withScalars(storedColumns.scalars);
    const relation: QueryRelationNode | undefined = viewRelation(table.viewRelation);
    const { declaredColumns } = table.viewRelation;
    this.base = {
      ...tableIdentifiers(table.cached, table.name, table.table),
      ...(relation !== undefined ? { relation } : {}),
      ...(declaredColumns !== undefined ? { declaredColumns } : {}),
      ...(where !== undefined ? { where } : {}),
      ...this.#classified,
    };
    this.windowPredicate =
      timestamp === undefined
        ? undefined
        : windowPlaceholderMacro(table.cached, timestamp)
            .lower(dialect.context, table.cached)
            .parse(dialect.context);
    this.windowedWhere = and(table.cached, where, this.windowPredicate);
  }

  /** The cached builders of the relation; see `ParameterizedViewRelationNode.cached`. */
  get cached(): CachedQuery {
    return this.#table.cached;
  }

  /**
   * Passes the relation, the timestamp, the base spec, the window predicates
   * and the timed scalars to `mark`.
   */
  markInterned(mark: InternedMark): void {
    mark.node(this.#table);
    mark.value(this.timestamp);
    const { alias, physical, relation, where } = this.base;
    mark.node(alias);
    mark.node(physical);
    mark.value(relation);
    mark.value(where);
    markClassifiedScalars(this.base, mark);
    mark.value(this.windowPredicate);
    mark.value(this.windowedWhere);
    for (const timed of this.#timed.values()) {
      markClassifiedScalars(timed, mark);
      mark.value(timed.bucket);
    }
  }

  /**
   * The table's classified scalars with `_ts` over {@link timestamp} and,
   * under a bucket unit, `_time_bucket` over an interval of `unit` whose
   * count is the `_time_bucket_count` placeholder, which a level with a time
   * range reads, with that interval as `bucket`. The classification is built
   * once per unit that a level reads. A table without a timestamp adds no
   * time scalar.
   */
  timed(unit: QueryIntervalUnit | undefined): TimedTableScalars {
    const { timestamp } = this;
    const preparation = this.#table.preparation;
    if (timestamp === undefined) {
      return this.#classified;
    }
    const read = unit ?? '';
    let timed = this.#timed.get(read);
    if (timed === undefined) {
      const dialect = this.#dialect;
      const scalars = new Map<string, TableScalar>(this.storedColumns?.scalars);
      // The time scalars align to UTC; a level with another time zone is refused.
      const { cached } = this.#table;
      const ts = cached.timestamp(timestamp, UTC).lower(dialect.context, cached);
      scalars.set(TIMESTAMP, { body: ts, derived: false, internal: false });
      if (unit === undefined) {
        timed = preparation.withScalars(scalars);
      } else {
        const { uncached } = cached.layer;
        const bucket = uncached.intervalPlaceholder(TIME_BUCKET_COUNT, unit);
        const body = uncached.timeBucket(timestamp, bucket, UTC).lower(dialect.context, cached);
        scalars.set(TIME_BUCKET, { body, derived: false, internal: false });
        timed = { ...preparation.withScalars(scalars), bucket };
      }
      this.#timed.set(read, timed);
    }
    return timed;
  }
}
