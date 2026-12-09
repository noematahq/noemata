import { refusalError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import {
  planDeclaredTables,
  type PendingDeclaredTables,
  type ResourceNotice,
  type TableAdoption,
} from '@noemata/clickhouse/shared/db/tables/table_plan.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { PendingColumn } from '@noemata/frames/shared/view/model/pending_table.ts';
import { counted } from '@noemata/std/counted.ts';
import type { ProjectDB } from '../project/db/project_db.ts';

/**
 * Notices and pending table changes from comparing the checkout's enabled
 * `table` entries with the database, when publication accepts every entry.
 */
export interface DeclaredTableComparison {
  /** The differences that publication reports and does not act on. */
  notices: readonly ResourceNotice[];
  /** The existing tables without an owner that the next publication adopts after approval. */
  adoptions: readonly TableAdoption[];
  /** The tables and columns that the next publication adds. */
  pending: PendingDeclaredTables;
}

/** The comparison of a checkout without an enabled `table` entry. */
export const NO_DECLARED_TABLES: DeclaredTableComparison = {
  notices: [],
  adoptions: [],
  pending: { entries: new Map(), tables: [] },
};

/**
 * Compares the enabled `table` entries of `store` with the database of
 * `db`, as a publication of the checkout does (`planDeclaredTables`). The
 * comparison reads the catalog as the current user without a lock or
 * database changes. A store without an enabled `table` entry opens no
 * connection.
 *
 * Throws the error that publication reports when it refuses an entry
 * (`refusalError`).
 */
export async function compareDeclaredTables(
  db: ProjectDB,
  store: FrameStore,
  signal: AbortSignal,
): Promise<DeclaredTableComparison> {
  const { tableDeclarations } = await store.resourceDeclarations();
  if (tableDeclarations.length === 0) {
    return NO_DECLARED_TABLES;
  }
  const { connection, database, deployment } = await db.connect({
    requestTimeout: null,
    coordination: async () => 'none',
  });
  const plan = await planDeclaredTables({
    sql: connection.resources,
    declarations: tableDeclarations,
    deployment,
    database,
    signal,
  });
  const refused = refusalError(plan.refusals);
  if (refused !== null) {
    throw refused;
  }
  return { notices: plan.notices, adoptions: plan.adoptions, pending: plan.pending };
}

/**
 * Formats each notice and each pending table for `noemata test` output.
 * Pending-table lines describe the values queries read before publication.
 */
export function formatDeclaredTables(comparison: DeclaredTableComparison): string[] {
  return [
    ...comparison.notices.map(
      (notice) => `${notice.table} (${notice.resource}): ${notice.message}`,
    ),
    ...comparison.adoptions.map(
      ({ table }) =>
        `${table}: the table has no owner. \`noemata publish\` adopts it after confirmation or with \`--adopt-tables\`.`,
    ),
    ...comparison.pending.tables.map(({ table, pending }) => {
      if ('created' in pending) {
        return `${table}: the table does not exist, and the next publication creates it. Queries read it as a table without rows.`;
      }
      const columns = [...pending.added.columns];
      return (
        `${table}: the next publication adds ${counted(columns.length, 'column')} to the table. ` +
        `Queries read ${columns.map(readOf).join(', ')}.`
      );
    }),
  ];
}

/** What a query reads for the pending column `name`. */
function readOf([name, column]: [string, PendingColumn]): string {
  return column.default === null
    ? `"${name}" as the default value of \`${column.type}\``
    : `"${name}" as its default \`${column.default}\``;
}
