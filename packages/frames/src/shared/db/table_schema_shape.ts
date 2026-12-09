import type { QueryRelationNode } from '@noemata/sql/query_node.ts';

/**
 * The two halves of a view table's exposed columns: the physical table whose
 * own columns only the backend knows, and the names the view projects on top of
 * them. Together they are the names `ViewCompiler.compileTableSchema`'s
 * projection resolves — the same answer for a fraction of the work, because the
 * half that needs the database is shared by every alias reading that table.
 *
 * The one divergence is a scalar that shadows a physical column of the same
 * name: the projection then carries both, and a dialect that disambiguates them
 * (ClickHouse renames the `*` one to `<table>.<name>`) surfaces a qualified
 * extra. Callers ask "does this table resolve field F", and a qualified name is
 * never such an F, so the set below is the one they want.
 */
export interface TableSchemaShape {
  /** The physical table the view alias reads — `otel_logs` for a `logs` alias. */
  table: string;
  /** The relation the alias reads in place of {@link table}; see `ViewTableSpec.relation`. */
  relation?: QueryRelationNode;
  /**
   * The column types of {@link table} by column name, when a `table` entry
   * declares the table (`ViewTableSpec.declaredColumns`). The table then has
   * these columns, and no lookup asks the database for them.
   */
  declaredColumns?: ReadonlyMap<string, string>;
  /** The names the view's per-row scalars project alongside the table's own columns. */
  scalarNames: readonly string[];
}
