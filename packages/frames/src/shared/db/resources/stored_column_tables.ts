import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { FALSE } from '@noemata/sql/query_literals.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../../view/model/view_scalar_node.ts';
import { TableSpecs, tableSpecs } from '../table_specs.ts';
import type { InstalledResourcesNode } from './installed_resources_node.ts';
import type { DBResourceDriver } from './resource_driver.ts';
import type { ResourceNode } from './resource_node.ts';
import { declaredColumns, storedColumnJoin, type DeclaredColumnKey } from './stored_column_join.ts';
import { substituteStoredColumns } from './substitute_stored_columns.ts';

/** Returns the node of the latest discovery of a physical table, as one compile reads it. */
export type TableDiscovery = (table: string) => InstalledResourcesNode | undefined;

/** The specs of one view table under the installed columns of one discovery. */
class StoredColumnTable {
  readonly relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>;
  /** The `column` declarations reachable from {@link relation}. */
  readonly declared: readonly ResourceNode[];
  /**
   * Whether the `table` entry that declares the relation's physical table
   * lists the columns: the declaration then answers which route param columns
   * the table has, and discovery is not read for them.
   */
  readonly declaresColumns: boolean;
  /**
   * Whether the declaration of the relation's physical table lacks a route
   * param's column. The specs then use `false` as their predicate under every
   * discovery. `false` for a table without a declaration.
   */
  readonly lacksDeclaredColumn: boolean;
  /** The discovery {@link specs} were built for; `null` before the first build. */
  installed: InstalledResourcesNode | undefined | null = null;
  /**
   * The specs under {@link installed}: the relation's own when no stored
   * column applies. With {@link lacksDeclaredColumn}, the specs with the
   * `false` predicate.
   */
  specs: TableSpecs | undefined;

  constructor(
    relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    declared: readonly ResourceNode[],
  ) {
    this.relation = relation;
    this.declared = declared;
    const { declaredColumns } = relation.viewRelation;
    this.declaresColumns = declaredColumns !== undefined;
    this.lacksDeclaredColumn =
      declaredColumns !== undefined &&
      relation.lacksRouteColumn((column) => declaredColumns.has(column));
  }
}

/**
 * The specs that a view instance's levels read for each of its view tables:
 * the relation's own specs (`ParameterizedViewRelationNode.specs`), or specs
 * whose scalars and predicate read the installed stored columns of the
 * table's latest discovery (see `storedColumnJoin` and
 * `substituteStoredColumns`), or specs whose predicate is `false` when the
 * discovery shows that the table lacks a route param's column
 * (`ParameterizedViewRelationNode.lacksRouteColumn`).
 *
 * This is a cache. Its key is the view table alias, and each entry holds the
 * specs of one discovery node of the table, which a read under another node
 * replaces. Its bound is the number of view tables of the instance's view.
 * The compiler's facts of one view instance (`ViewInstanceNode.engineFacts`)
 * own it, and disposing the instance releases it. The specs of a table whose
 * join is not empty keep the join (`StoredColumnSubstitution.join`) with the
 * expressions a level reads as the internal row scalars of their columns
 * (`StoredColumnJoin.levelExpressions`): one entry per joined expression,
 * keyed by its structural key.
 *
 * A table with no `column` declaration and no route-column comparison uses
 * its relation's own specs without reading discovery. If discovery contains
 * no stored columns, the table uses its own specs after checking the
 * discovery node once.
 *
 * A table that a `table` entry declares compares its route param columns
 * with the declared columns (`ViewRelationNode.declaredColumns`) in place of
 * the discovery's. It reads discovery only for its `column` declarations.
 */
export class StoredColumnTables implements InternedHolder {
  readonly #tables = new Map<string, StoredColumnTable>();
  readonly #columnKey: DeclaredColumnKey;
  readonly #readsColumn: DBResourceDriver['readsColumn'];

  /**
   * Uses the database resource driver's `columnKey` and `readsColumn` methods.
   */
  constructor(columnKey: DeclaredColumnKey, readsColumn: DBResourceDriver['readsColumn']) {
    this.#columnKey = columnKey;
    this.#readsColumn = readsColumn;
  }

  /**
   * The specs of the view table `name` of the relation `table` in `dialect`.
   * Reads discovery for tables with a `column` declaration or route-column
   * comparison. Compilation records each discovery read. If a route param's
   * column is missing, the returned specs use `false` as their predicate.
   */
  specs(
    name: string,
    table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    dialect: QueryDialect,
    discovered: TableDiscovery,
  ): TableSpecs {
    let entry = this.#tables.get(name);
    if (entry === undefined || entry.relation !== table) {
      entry = new StoredColumnTable(table, declaredColumns(table));
      this.#tables.set(name, entry);
    }
    if (entry.lacksDeclaredColumn) {
      return (entry.specs ??= new TableSpecs(table, dialect, null, FALSE));
    }
    if (entry.declared.length === 0 && (entry.declaresColumns || !table.comparesRouteColumns)) {
      return table.specs(dialect, tableSpecs);
    }
    const installed = discovered(table.table);
    if (installed === entry.installed) {
      return entry.specs!;
    }
    const specs =
      !entry.declaresColumns &&
      installed !== undefined &&
      table.lacksRouteColumn((column) => this.#readsColumn(installed.body, column))
        ? new TableSpecs(table, dialect, null, FALSE)
        : substitutedSpecs(entry, installed, dialect, this.#columnKey);
    entry.installed = installed;
    entry.specs = specs;
    return specs;
  }

  /** Passes the kept specs to `mark`. */
  markInterned(mark: InternedMark): void {
    for (const entry of this.#tables.values()) {
      mark.value(entry.specs);
    }
  }
}

/**
 * The specs of `entry`'s relation under `installed`: the relation's own when
 * the relation reads a tagged `from`, whose rows may not expose the
 * physical table's stored columns, or when no reachable declaration joins an
 * installed stored column.
 */
function substitutedSpecs(
  entry: StoredColumnTable,
  installed: InstalledResourcesNode | undefined,
  dialect: QueryDialect,
  columnKey: DeclaredColumnKey,
): TableSpecs {
  const { relation } = entry;
  const own = relation.specs(dialect, tableSpecs);
  if (
    installed === undefined ||
    installed.body.columns.size === 0 ||
    own.base.relation !== undefined
  ) {
    return own;
  }
  const join = storedColumnJoin(relation, entry.declared, installed, columnKey);
  if (join.expressions.size === 0) {
    return own;
  }
  const substitution = substituteStoredColumns(relation, join, relation.cached);
  return new TableSpecs(relation, dialect, substitution, substitution.where);
}
