import { bool, utf8, type DataType } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import type {
  CatalogFileFields,
  CatalogFileRow,
  CatalogRow,
} from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { fileStemOf } from '@noemata/frames-store/file_kinds.ts';
import { boundOwnerFrameId, boundFrameId, type FileFrame } from '../store/file_frame.ts';
import type { CATALOG_EXPRESSIONS } from '../blocks/nodes/expressions/catalog/resolve_catalog_paths.ts';
import { CatalogEntryError } from './catalog_entry_error.ts';
import type { CatalogFilter } from './catalog_filter.ts';
import { NO_CATALOG_PLAN, type CatalogPlan } from './catalog_planner.ts';
import type { ObjectKind } from './object_keys.ts';
import type { WorkspaceCatalogs } from './workspace_catalogs.ts';

/** An error from listing a file or one of its entries. */
export interface CatalogError {
  /** Workspace path of the file. */
  path: string;
  error: Error;
}

/** The type of a catalog column: an Arrow type, or `json` for a column of JSON values. */
export type CatalogColumnType = DataType | 'json';

/** What a listing adds to the rows beyond the files' entries. */
export interface CatalogListOptions {
  /** Whether rows include `Change` from a publication preview. */
  plan: boolean;
}

/** A kind of workspace catalog, shared by its list command and its expression. */
export interface CatalogKind<TRow extends CatalogFileRow> {
  /** The expression that reads the catalog. */
  expression: (typeof CATALOG_EXPRESSIONS)[number];
  /**
   * Lists rows from the files selected by `filter`, sorted by ref. Listing
   * errors appear in `Error`. Reads end when `signal` aborts.
   */
  list(
    catalogs: WorkspaceCatalogs,
    filter: CatalogFilter,
    signal: AbortSignal,
    options: CatalogListOptions,
  ): Promise<TRow[]>;
  /** The column types, in column order. */
  columns: { [K in keyof TRow]-?: CatalogColumnType };
}

/** The column types of the columns that every catalog row has. */
export const CATALOG_FILE_COLUMNS = {
  Ref: utf8(),
  Name: utf8(),
  Path: utf8(),
  FrameId: utf8(),
  Route: utf8(),
  OwnerFrameId: utf8(),
  Local: bool(),
  Error: utf8(),
} satisfies { [K in keyof CatalogFileRow]-?: CatalogColumnType };

/** Builds a table with `kind`'s columns and types, including when `rows` is empty. */
export function catalogTable<TRow extends CatalogFileRow>(
  kind: CatalogKind<TRow>,
  rows: readonly TRow[],
): Table {
  return rowsTable(kind.columns, rows);
}

/**
 * Builds a table of `rows` with one column per entry of `columns`, in its
 * order and type, including when `rows` is empty. A `json` column holds any
 * JSON value under a `json` codec.
 */
export function rowsTable<TRow extends object>(
  columns: { [K in keyof TRow]-?: CatalogColumnType },
  rows: readonly TRow[],
): Table {
  const arrays: Record<string, unknown[]> = {};
  const types: Record<string, DataType> = {};
  const columnMeta: Record<string, { codec: 'json' }> = {};
  for (const [name, type] of Object.entries(columns) as Array<
    [keyof TRow & string, CatalogColumnType]
  >) {
    arrays[name] = rows.map((row) => row[name]);
    if (type === 'json') {
      columnMeta[name] = { codec: 'json' };
    } else {
      types[name] = type;
    }
  }
  return Table.fromArrays(arrays, { types, columnMeta });
}

/** Flattens per-file listing errors into {@link CatalogError}s. */
export function catalogErrors(errors: ReadonlyMap<string, readonly Error[]>): CatalogError[] {
  return [...errors].flatMap(([path, pathErrors]) => pathErrors.map((error) => ({ path, error })));
}

/** Returns the file columns for an entry in `path`. */
export function catalogFileFields(
  path: string,
  ref: string,
  name: string,
  fileFrame: FileFrame | null,
): CatalogFileFields {
  return {
    Ref: ref,
    Name: name,
    Path: path,
    FrameId: boundFrameId(fileFrame),
    Route: fileFrame?.routeId ?? null,
    OwnerFrameId: boundOwnerFrameId(fileFrame),
    Local: isLocalPath(path),
  };
}

/** The column types of the columns that every entry row has. */
export const CATALOG_ROW_COLUMNS = {
  ...CATALOG_FILE_COLUMNS,
  Enabled: bool(),
  Change: utf8(),
} satisfies { [K in keyof CatalogRow]-?: CatalogColumnType };

/** Returns the preview's changes to objects of `kind` in the files `filter` selects, or no changes when `options.plan` is false. */
export function catalogPlan(
  catalogs: WorkspaceCatalogs,
  kind: ObjectKind,
  filter: CatalogFilter,
  signal: AbortSignal,
  options: CatalogListOptions,
): Promise<CatalogPlan> {
  return options.plan
    ? catalogs.planChanges(kind, filter, signal)
    : Promise.resolve(NO_CATALOG_PLAN);
}

/**
 * Applies listing and publication-plan errors to `rows`, then sorts by ref.
 * Entry errors affect their matching rows. Other listing errors affect every
 * row from their file. A plan error affects only the rows of its file that
 * have no other error. Missing rows are added for failed entries or files.
 * Each row's `Error` contains distinct messages on separate lines.
 */
export function rowsWithErrors<TRow extends CatalogFileRow>(
  catalogs: WorkspaceCatalogs,
  rows: readonly TRow[],
  errors: readonly CatalogError[],
  planErrors: readonly CatalogError[],
  errorRow: (fields: CatalogFileFields, error: string) => TRow,
): TRow[] {
  const byRef = new Map(rows.map((row) => [row.Ref, row]));
  const byPath = Map.groupBy(rows, (row) => row.Path);
  const messages = new Map(
    rows.flatMap((row): [string, Set<string>][] =>
      row.Error === null ? [] : [[row.Ref, new Set([row.Error])]],
    ),
  );
  const add = (ref: string, message: string) => {
    messages.set(ref, (messages.get(ref) ?? new Set()).add(message));
  };
  const addRow = (path: string, ref: string, name: string, message: string) => {
    const row = errorRow(catalogFileFields(path, ref, name, catalogs.fileFrameOf(path)), message);
    byRef.set(ref, row);
    byPath.set(path, [...(byPath.get(path) ?? []), row]);
  };
  /** Adds `message` to matching rows in `path`, or adds a file row when none exist. */
  const addToFile = (path: string, message: string, applies: (row: TRow) => boolean) => {
    const fileRows = byPath.get(path) ?? [];
    if (fileRows.length === 0) {
      addRow(path, path, fileStemOf(path), message);
    }
    for (const row of byPath.get(path) ?? []) {
      if (applies(row)) {
        add(row.Ref, message);
      }
    }
  };
  for (const { path, error } of errors) {
    if (!CatalogEntryError.is(error)) {
      addToFile(path, error.message, () => true);
      continue;
    }
    if (!byRef.has(error.ref)) {
      addRow(path, error.ref, error.entry, error.message);
    }
    add(error.ref, error.message);
  }
  // A draft problem is already on its rows; a plan error explains why `Change` is unknown on the others.
  const listed = new Set(messages.keys());
  for (const { path, error } of planErrors) {
    addToFile(path, error.message, (row) => !listed.has(row.Ref));
  }
  return [...byRef.values()]
    .map((row) => {
      const rowMessages = messages.get(row.Ref);
      return rowMessages === undefined ? row : { ...row, Error: [...rowMessages].join('\n') };
    })
    .sort((a, b) => a.Ref.localeCompare(b.Ref));
}
