import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { PendingTableDialect } from '../model/pending_table.ts';
import type { ViewScalarNode, ViewExpressionScalarNode } from '../model/view_scalar_node.ts';
import type { MeasureTable } from './validate_measures.ts';

/** The table whose measures a {@link ViewMeasureLowering} lowers, with its name for errors. */
export interface MeasureLoweringTable extends MeasureTable {
  readonly name: string;
  /**
   * The cached builders of the relation whose measures are lowered; see
   * `ViewRelationNode.cached`.
   */
  readonly cached: CachedQuery;
}

/**
 * Returns `subset` of the scalars of `table` with each measure replaced by
 * the expression scalars that compute it, in `subset`'s order with each
 * measure's helpers at the measure's position. A measure the table cannot
 * lower is dropped. A measure reads the whole of `table`, so a `rate`
 * resolves the counter it divides wherever the table declares it.
 */
export type ViewMeasureLowering = (
  table: MeasureLoweringTable,
  subset: ReadonlyMap<string, ViewScalarNode>,
) => ReadonlyMap<string, ViewExpressionScalarNode>;

/**
 * The dialect a store resolves its views for. The database package exports
 * the view dialect of its database, and the driver holds it as
 * `DBDriver.viewDialect`.
 */
export interface ViewDialect {
  /** The SQL dialect in which the view's SQL parses, analyses and renders. */
  readonly query: QueryDialect;
  /** The lowering of a view table's measures to the scalar expressions that read them. */
  readonly measures: ViewMeasureLowering;
  /**
   * The SQL that reads a declared table as the next publication leaves it.
   * A view reads it for the declared tables its store was given as pending
   * (`FrameStoreOptions.pendingTables`).
   */
  readonly pendingTables: PendingTableDialect;
}
