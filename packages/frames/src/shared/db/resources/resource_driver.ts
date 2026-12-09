import type {
  InstalledColumn,
  InstalledResources,
  InstalledRollup,
  InstalledRollupDefinition,
} from '@noemata/db/resources/installed_resources.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import type { DBQuery } from '../db_driver.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ResourceTable } from './resolve_resource_table.ts';
import type { ResourceNode } from './resource_node.ts';
import type { RollupInlinePlanner, RollupOffer } from './rollup_offer.ts';
import type { RollupRawRows } from './rollup_read.ts';

/** Whether a driver supports a resource declaration. */
export type ResourceSupport = { ok: true } | { ok: false; reason: string };

/**
 * Resolves a projection item to a physical column, a stored expression key,
 * or a reason the item cannot be stored.
 */
export type ProjectionItem = { physical: string } | { stored: string } | { refused: string };

/**
 * View tables and declarations available when a driver checks a resource.
 */
export interface ResourceContext {
  /** The view tables declarations reference, by the reference. */
  tables: ReadonlyMap<string, ResourceTable>;
  /** Declarations planned together, by name. */
  declarations: ReadonlyMap<string, DeclaredResource>;
  /** Deployment name used for rollup objects and the `_deployment_name` scalar. */
  deployment: string;
}

/** Resource discovery and support checks for one database. */
export interface DBResourceDriver {
  /**
   * Reads the resources of each of `tables` from the database catalog
   * through `query`, in order. A table's entry is `undefined` when its result
   * cannot be read; the call rejects when a query fails. The engine caches
   * results by table.
   */
  discover(
    tables: readonly string[],
    query: DBQuery,
  ): Promise<ReadonlyArray<InstalledResources | undefined>>;
  /** Checks whether the database supports `declaration`. */
  supports(declaration: DeclaredResource, context: ResourceContext): ResourceSupport;
  /**
   * Resolves a projection item or column expression against `table`.
   */
  projectionItem(table: ResourceTable, item: string): ProjectionItem;
  /**
   * Checks whether `type` parses as a column type in the database's SQL, such
   * as `LowCardinality(String)`. The check reads the text only; it does not
   * ask the database whether the type exists.
   */
  columnType(type: string): ResourceSupport;
  /**
   * Checks whether `codec` parses as a column's codec list in the database's
   * SQL, such as `Delta(8), ZSTD(1)`. The check reads the text only.
   */
  columnCodec(codec: string): ResourceSupport;
  /**
   * Checks whether `type` parses as one skip index type in the database's
   * SQL, such as `bloom_filter(0.01)`. The check reads the text only.
   */
  indexType(type: string): ResourceSupport;
  /**
   * The key under which discovery files the installed column that stores the
   * expression of the `column` declaration `declaration`
   * (`InstalledResources.columns`), or `null` for a declaration that stores
   * no expression. A resource node keeps the key (`ResourceNode.columnKey`).
   */
  columnKey(declaration: ResourceNode): string | null;
  /**
   * Whether the table represented by `installed` can read `column`. Returns
   * `false` only when the catalog's `InstalledResources.physicalColumns`
   * proves that the column is missing.
   */
  readsColumn(installed: InstalledResources, column: string): boolean;
  /**
   * Builds the offer of `resource`, a rollup declaration, as the deployment
   * `deployment` would install it. Read it through `rollupOffer`, which keeps
   * the offer on the resource node.
   */
  rollupOffer(resource: ResourceNode, deployment: string): RollupOffer;
  /**
   * Reads the columns of an installed rollup whose definition is
   * `definition` and whose grain is `grain` from the raw rows of its source
   * table `source`, for the raw edges of a routed read.
   */
  rollupRawRows(
    source: string,
    definition: InstalledRollupDefinition,
    grain: TimeInterval,
  ): RollupRawRows;
  /**
   * The planner of the aggregate calls that one level writes itself, over
   * the level's view table `relation`. A compile builds one for each level it
   * matches with rollups and keeps neither the planner nor its plans.
   */
  rollupInlinePlanner(relation: ParameterizedViewRelationNode): RollupInlinePlanner;
  /**
   * Returns the rollups installation accepts for `declaration` and
   * `deployment`. Each returned rollup is ready, not retired, and covers
   * `covered`. Returns an empty list for another declaration kind or when
   * installation refuses every variant. Plan-demand analysis treats these
   * rollups as installed.
   */
  installedRollups(
    declaration: ResourceNode,
    deployment: string,
    covered: { readonly fromMs: number; readonly toMs: number },
  ): readonly InstalledRollup[];
  /**
   * Returns the materialized column created for `declaration`, owned by the
   * declaration and keyed by {@link columnKey}. Returns `null` when the
   * declaration stores no expression. Plan-demand analysis treats the column
   * as installed.
   */
  installedColumn(declaration: ResourceNode): InstalledColumn | null;
}
