import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import type {
  CatalogFileRow,
  CatalogRow,
  ConnectorCatalogRow,
  ResourceCatalogRow,
  WorkflowCatalogRow,
} from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { ListOptions, ListResult } from '@noemata/frames-schema/commands/list_specs.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CatalogFilter } from '../catalog/catalog_filter.ts';
import { catalogTable, type CatalogKind } from '../catalog/catalog_kind.ts';
import { CONNECTOR_CATALOG } from '../catalog/connector_catalog.ts';
import { RESOURCE_CATALOG } from '../catalog/resource_catalog.ts';
import { WORKFLOW_CATALOG, workflowCatalogRowOf } from '../catalog/workflow_catalog.ts';
import type { FrameStore } from '../store/frame_store.ts';

/** The fields of a command context that a list command reads. */
export type ListContext = Pick<CommandContext<ListOptions>, 'args' | 'io' | 'signal'>;

/** Lists the workflows in `store`. */
export async function listWorkflows(
  store: FrameStore,
  context: ListContext,
): Promise<ListResult<WorkflowCatalogRow>> {
  const { entries } = await listCatalog(
    store,
    context,
    WORKFLOW_CATALOG,
    entryLines((row) => [row.Ref, row.Title]),
  );
  return { entries: entries.map(workflowCatalogRowOf) };
}

/** Lists the resources in `store`. */
export function listResources(
  store: FrameStore,
  context: ListContext,
): Promise<ListResult<ResourceCatalogRow>> {
  return listCatalog(
    store,
    context,
    RESOURCE_CATALOG,
    entryLines((row) => [row.Ref, `${row.Kind} on ${row.Table}`]),
  );
}

/** Lists resources in `store` as a table with the columns of `@expr/from_resources`. */
export async function listResourcesTable(store: FrameStore, context: ListContext): Promise<Table> {
  const { entries } = await listResources(store, context);
  return catalogTable(RESOURCE_CATALOG, entries);
}

/** Lists the connectors in `store`. */
export function listConnectors(
  store: FrameStore,
  context: ListContext,
): Promise<ListResult<ConnectorCatalogRow>> {
  return listCatalog(
    store,
    context,
    CONNECTOR_CATALOG,
    entryLines((row) => [row.Ref, row.Template === null ? 'inline' : `uses ${row.Template}`]),
  );
}

/**
 * Lists the rows of `kind` selected by the path and owner options. Logs one
 * line per row, using error level when `Error` is set.
 */
export async function listCatalog<TRow extends CatalogFileRow>(
  store: FrameStore,
  { args, io, signal }: ListContext,
  kind: CatalogKind<TRow>,
  lines: (rows: readonly Extract<TRow, { Error: null }>[]) => string[],
): Promise<ListResult<TRow>> {
  const rows = await kind.list(store, listFilter(args), signal, { plan: false });
  signal.throwIfAborted();
  const listed = rows.filter((row): row is Extract<TRow, { Error: null }> => row.Error === null);
  const failed = rows.filter((row) => row.Error !== null);
  for (const line of lines(listed)) {
    io.log('info', line);
  }
  for (const row of failed) {
    io.log('error', `${row.Ref}: ${row.Error}`);
  }
  return { entries: rows };
}

/**
 * Returns the catalog filter selected by the path and owner options. `imports`,
 * which the publication preview accepts, selects the `imports` owner scope and
 * takes precedence over `subtree`. Throws when `--subtree` or `--imports` is
 * used without `--owner`.
 */
export function listFilter(
  options: Pick<ListOptions, 'paths' | 'owner' | 'subtree'> & { imports?: boolean },
): CatalogFilter {
  if (options.subtree === true && options.owner === undefined) {
    throw new CommandRequestError('--subtree requires --owner');
  }
  if (options.imports === true && options.owner === undefined) {
    throw new CommandRequestError('--imports requires --owner');
  }
  return {
    paths: options.paths ?? null,
    owner:
      options.owner === undefined
        ? null
        : {
            frameId: options.owner,
            scope:
              options.imports === true ? 'imports' : options.subtree === true ? 'subtree' : 'self',
          },
  };
}

/** Returns lines with the enabled state, ref, and detail of each entry, in aligned columns. */
function entryLines<TRow extends Extract<CatalogRow, { Error: null }>>(
  columns: (row: TRow) => [string, string],
): (rows: readonly TRow[]) => string[] {
  return (entries) => {
    const rows = entries.map((entry): [string, string, string] => [
      entry.Enabled ? 'enabled' : 'disabled',
      ...columns(entry),
    ]);
    const state = Math.max(0, ...rows.map(([cell]) => cell.length));
    const ref = Math.max(0, ...rows.map(([, cell]) => cell.length));
    return rows.map(
      ([enabled, entryRef, detail]) =>
        `${enabled.padEnd(state)}  ${entryRef.padEnd(ref)}  ${detail}`,
    );
  };
}
