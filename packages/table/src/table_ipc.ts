import { tableFromIPC, type Table as ArrowTable } from '@uwdata/flechette';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import type { ColumnMeta, TableMeta } from '@noemata/table/value_meta.ts';
import { Table } from '@noemata/table/table.ts';

/**
 * Schema-level metadata key carrying the Noemata wrapper's `meta` and
 * `columnMeta` through Arrow IPC. Flechette round-trips `Schema.metadata`
 * intact (verified for 2.5.0), so the one stream preserves both the Arrow
 * types and the frames-level metadata that lives outside Arrow.
 */
const TABLE_META_KEY = 'noemata:table';

interface StoredTableMeta {
  meta: TableMeta;
  column_meta: Readonly<Record<string, ColumnMeta>>;
}

/**
 * The part of a table's `meta` that an IPC stream stores: `all` of it, or
 * everything but the provenance (`without_source`, see `Table.source`). A
 * provenance can hold values that print SQL text when they are written as
 * JSON, such as the provenance of an in-memory execution.
 */
export type TableIPCMeta = 'all' | 'without_source';

/**
 * Serialize a {@link Table} to Arrow IPC stream bytes with full fidelity:
 * column types survive natively, and the wrapper's `meta`/`columnMeta` ride
 * as schema metadata, all of it or without the provenance (`stored`). The
 * inverse is {@link tableFromIPCBytes}. The schema object is shared with the
 * live table, so the metadata stash is restored before returning —
 * serialization has no observable side effect. A transport to another
 * process keeps the provenance, which is the default.
 */
export function tableToIPCBytes(table: Table, stored: TableIPCMeta = 'all'): Uint8Array {
  const arrow = table.toArrow();
  const previous = arrow.schema.metadata;
  arrow.schema.metadata = new Map([[TABLE_META_KEY, storedTableMeta(table, stored)]]);
  try {
    return encodeArrowIPC(arrow);
  } finally {
    arrow.schema.metadata = previous;
  }
}

/**
 * Rebuild a {@link Table} from {@link tableToIPCBytes} output — types and
 * metadata intact, including the row order the table was encoded with. The
 * returned table's Arrow schema no longer holds the stored metadata text.
 * 64-bit integer columns come back as `bigint`
 * (`ARROW_READ_OPTIONS`), as every table reads them, so a value serialized as
 * bigint on the way out does not become a lossy number on the way in.
 */
export function tableFromIPCBytes(bytes: Uint8Array): Table {
  const arrow = tableFromIPC(bytes, ARROW_READ_OPTIONS);
  const { metadata } = arrow.schema;
  const stored = metadata?.get(TABLE_META_KEY);
  if (stored === undefined) {
    return Table.fromArrow(arrow);
  }
  // Keep parsed metadata on the Table instead of its Arrow schema.
  metadata!.delete(TABLE_META_KEY);
  if (metadata!.size === 0) {
    arrow.schema.metadata = null;
  }
  return tableWithStoredMeta(arrow, stored);
}

/**
 * The table that `tableFromIPCBytes(tableToIPCBytes(table, stored))` returns,
 * over `table`'s own Arrow columns. Only `meta` and `columnMeta` pass through
 * the JSON text that the IPC stream stores, so a `Map` in a table source
 * becomes an empty object here too.
 */
export function tableAsDecoded(table: Table, stored: TableIPCMeta = 'all'): Table {
  return tableWithStoredMeta(table.toArrow(), storedTableMeta(table, stored));
}

/** A table over `arrow` with the metadata, including the row order, in the JSON text `stored`. */
function tableWithStoredMeta(arrow: ArrowTable, stored: string): Table {
  const { meta, column_meta: columnMeta } = JSON.parse(stored) as StoredTableMeta;
  return Table.fromArrow(arrow, meta, columnMeta, meta.ordering);
}

/** The JSON text that {@link tableToIPCBytes} stores under {@link TABLE_META_KEY}. */
function storedTableMeta(table: Table, stored: TableIPCMeta): string {
  const meta =
    stored === 'without_source' && table.meta.source !== undefined
      ? { ...table.meta, source: undefined }
      : table.meta;
  return JSON.stringify({ meta, column_meta: table.columnMeta } as StoredTableMeta);
}
