import {
  Table as FlechetteTable,
  columnFromArray,
  tableFromColumns,
  tableFromIPC,
  Type,
  utf8,
} from '@uwdata/flechette';
import type { Column as ArrowColumn, DataType, Table as ArrowTable } from '@uwdata/flechette';
import type { InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { carryTimeMeta, type TimeContext } from '@noemata/table/time_context.ts';
import { alignArrowBatches } from '@noemata/table/align_batch_layout.ts';
import { inMemorySchemaOf } from '@noemata/table/in_memory_schema.ts';
import { Column } from '@noemata/table/column.ts';
import { normalizeArrowDates } from '@noemata/table/normalize_arrow_dates.ts';
import { crossTable } from '@noemata/table/ops/cross.ts';
import { takeColumns } from '@noemata/table/ops/take_columns.ts';
import { dedupeTable } from '@noemata/table/ops/dedupe.ts';
import { deriveTable, type DeriveEntry } from '@noemata/table/ops/derive.ts';
import { filterTable, type FilterPredicate } from '@noemata/table/ops/filter.ts';
import { joinLeftTable, type JoinKeys } from '@noemata/table/ops/join_left.ts';
import { mapTable } from '@noemata/table/ops/map.ts';
import { orderbyTable, type OrderbyKey } from '@noemata/table/ops/orderby.ts';
import { renameTable } from '@noemata/table/ops/rename.ts';
import { selectTable } from '@noemata/table/ops/select.ts';
import { sliceTable } from '@noemata/table/ops/slice.ts';
import { Row } from '@noemata/table/row.ts';
import { encodeColumnValues, resolveCodecSpec } from '@noemata/table/value_codec.ts';
import { encodedJsonColumn } from '@noemata/table/encoded_json_column.ts';
import {
  EMPTY_META,
  mergeMeta,
  type ColumnMeta,
  type TableMeta,
} from '@noemata/table/value_meta.ts';
import type { TableSource } from '@noemata/table/table_source.ts';
import {
  arrowColumnBuilderOptions,
  type TableCreateOptions,
} from '@noemata/table/table_create_options.ts';
import { DeferredArrow } from '@noemata/table/deferred_arrow.ts';
import {
  NO_ORDERING,
  orderingPrefix,
  sameOrdering,
  type TableOrderKey,
} from '@noemata/table/table_ordering.ts';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';
import {
  arrowBufferByteLength,
  describeArrowBuffers,
  type ArrowBufferTable,
} from '@noemata/table/arrow_buffers.ts';
import { arrowTablePacket } from './arrow_transport.ts';
import { TableBufferScope } from './table_buffer_scope.ts';
import { arrowTransportSchemas } from './arrow_transport_schema.ts';
import type {
  ArrowArenaInput,
  ArrowArenaPacket,
  ArrowArenaTable,
  ArrowTablePacket,
} from './arrow_transport_types.ts';
import {
  alignedArrowBatches,
  encodeArrowArenaTable,
  encodeArrowTable,
  type ArenaAllocator,
} from './arrow_metadata_writer.ts';

/**
 * A 2-D, columnar value backed by an Apache Arrow ({@link ArrowTable})
 * column store. Consumers interact with rows, columns, and cells through
 * {@link Table.row}, {@link Table.getChild}, etc., which return our
 * {@link Row}/{@link Column}/{@link import("./scalar.ts").Scalar} types.
 *
 * Cross the boundary explicitly when a raw Arrow handle is needed:
 * {@link Table.toArrow}, {@link Table.fromArrow}. Reaching into the
 * underlying representation outside of these methods is unsupported.
 *
 * Transformation methods (`filter`, `select`, `derive`, `map`,
 * `orderby`, …) delegate to the corresponding `ops/` module which
 * operates directly on Flechette columns.
 */

const EMPTY_COLUMN_META: Readonly<Record<string, ColumnMeta>> = Object.freeze({});

export interface TableField {
  readonly name: string;
  readonly type: DataType;
}

/** Counter used to assign IDs that are unique within a process. */
let lastTableId = 0;

export class Table {
  readonly #data: ArrowTable | DeferredArrow;

  get #arrow(): ArrowTable {
    return this.#data instanceof DeferredArrow ? this.#data.arrow : this.#data;
  }

  /**
   * Table-level presentation metadata (e.g. a `display` block).
   */
  readonly meta: TableMeta;

  /**
   * Per-column metadata (`format`, `label`, `codec`, …).
   * Propagates through transformations: kept for columns still in the
   * output, pruned for dropped columns, merged on joins (left wins on
   * collisions). Surfaced on {@link Column.meta} when accessing a
   * column via {@link Table.getChild}.
   */
  readonly columnMeta: Readonly<Record<string, ColumnMeta>>;

  /**
   * Provenance for this table: a {@link TableSource} tree describing how
   * it was produced (query, transport headers, related input tables). A
   * database result is a `database` leaf; {@link Table.joinLeft} /
   * {@link Table.cross} produce a `memory` node branching across their
   * inputs; single-input transforms (including rollup / unnest) carry it
   * forward unchanged. `undefined` for tables built from raw arrays.
   * Serves as the base for inspecting queries and query responses.
   *
   * Stored on the table-level {@link Table.meta} (the `source` key) so it
   * rides along every metadata-preserving transform without dedicated
   * plumbing; set / replaced via {@link Table.withSource}.
   */
  get source(): TableSource | undefined {
    return this.meta.source;
  }

  /**
   * Lazily-populated cache of {@link Column} wrappers, keyed by name.
   * Makes {@link Table.getChild} / {@link Table.getChildAt} return a
   * stable instance for a column over this table's lifetime, so any
   * per-column state a wrapper accumulates (e.g. a decode cache) is
   * shared across reads and referential equality holds. Metadata-only
   * copies share this cache. {@link Table.fromColumns} and
   * {@link Table.withColumnMeta} forward entries for unchanged columns.
   * `null` until a column is read or a metadata-only copy shares the cache,
   * so a table that is never read by column name allocates no map.
   */
  #columns: Map<string, Column> | null;

  /**
   * Lazy in-memory schema descriptor: names, orderability, scalar type per
   * column that supports scalar execution, and the Arrow type-id of every
   * other column. Read from {@link inMemorySchemaOf} on first use and kept
   * for the table's lifetime.
   */
  #inMemorySchema: InMemorySchema | undefined = undefined;

  /**
   * Identifies this immutable table within the process. The ClickHouse query
   * cache uses the ID to key uploaded tables without hashing their bytes.
   * Separately created tables with the same rows receive different IDs.
   * Assigned on first read.
   */
  get id(): string {
    return (this.#id ??= `t${++lastTableId}`);
  }

  #id: string | undefined = undefined;

  private constructor(
    arrow: ArrowTable | DeferredArrow,
    meta: TableMeta = EMPTY_META,
    columnMeta: Readonly<Record<string, ColumnMeta>> = EMPTY_COLUMN_META,
    ordering: readonly TableOrderKey[] = NO_ORDERING,
    columns: Map<string, Column> | null = null,
  ) {
    this.#columns = columns;
    this.#data = arrow;
    if (TableBufferScope.open !== null && !(arrow instanceof DeferredArrow)) {
      TableBufferScope.open.record(arrow);
    }
    // Prune `columnMeta` to the columns that actually exist in the
    // output. Keeps the map honest across transformations that drop
    // columns; stale entries can otherwise mask bugs by appearing to
    // "preserve" metadata for columns no longer in the table.
    const names = arrow.names;
    // The same honesty rule for the time context's column pointers. It is
    // applied here because every construction path funnels through this
    // constructor, including the producers outside `values/ops` that project
    // or re-alias columns. An operator that renames carries its pointers
    // itself: the mapping is the one thing the output schema cannot show.
    this.meta = withOrderingMeta(
      meta.time === undefined ? meta : carryTimeMeta(meta, { columns: names }),
      ordering,
      names,
    );
    this.columnMeta = prunedColumnMeta(columnMeta, names);
  }

  /**
   * The keys the rows are sorted by, empty when the order is unknown. Only
   * {@link withOrdering} and operators that keep the row order set it:
   * `filter`, `slice`, `dedupe`, a `take` of increasing indices, `select`,
   * `rename`, `derive`, `append`, `map` up to the first replaced key column,
   * and the metadata setters. `orderby` replaces it with its own keys. Every
   * other operator, including a table built from another table's `meta`,
   * starts with no ordering.
   */
  get ordering(): readonly TableOrderKey[] {
    return this.meta.ordering ?? NO_ORDERING;
  }

  /**
   * Hand off the underlying Arrow {@link ArrowTable}. This is the only
   * sanctioned boundary for handing a table to an Arrow-aware consumer
   * (IPC, Arrow-only utilities).
   */
  toArrow(): ArrowTable {
    return this.#arrow;
  }

  /** Construct a table with deferred column readers. */
  static fromDeferredArrow(
    arrow: DeferredArrow,
    meta: TableMeta,
    columnMeta: Readonly<Record<string, ColumnMeta>>,
  ): Table {
    return new Table(arrow, meta, columnMeta);
  }

  /** Existing immutable IPC, or null for a table constructed from columns. Never detach this buffer. */
  encodedArrow(): Uint8Array<ArrayBuffer> | null {
    return this.#data instanceof DeferredArrow ? this.#data.ipc : null;
  }

  /** Publish immutable column buffers, reusing a received descriptor without materializing it. */
  toArrowBuffers(): ArrowBufferTable {
    return this.#data instanceof DeferredArrow
      ? this.#data.buffers
      : describeArrowBuffers(this.#data);
  }

  /** Publish immutable inputs or pack independently owned outputs for a worker message. */
  toArrowPacket(shared: boolean): ArrowTablePacket {
    this.#claimTransportSchema();
    return this.#data instanceof DeferredArrow
      ? this.#data.packet(shared)
      : arrowTablePacket(this.#data, shared);
  }

  /**
   * Lets transport reuse the encoded schema shared by tables with equal
   * in-memory fields and codecs.
   */
  #claimTransportSchema(): void {
    arrowTransportSchemas.claim(this.#data.schema, this.getSchema());
  }

  /**
   * A packet that references none of this table's buffers: every view,
   * including views of shared buffers, is copied into new storage.
   */
  toCopiedArrowPacket(shared: boolean): ArrowTablePacket {
    this.#claimTransportSchema();
    return encodeArrowTable(this.#arrow, shared, true);
  }

  /**
   * The object that holds this table's Arrow storage. Tables derived from this
   * one by metadata changes alone hold the same object.
   */
  get storage(): ArrowTable | DeferredArrow {
    return this.#data;
  }

  /**
   * Copy the rows into one block from `allocate` ({@link encodeArrowArenaTable}).
   * Returns `'unaligned'` when the columns' batches have different boundaries,
   * and `null` when `allocate` returns `null`.
   */
  toArenaPacket(allocate: ArenaAllocator): ArrowArenaPacket | 'unaligned' | null {
    const arrow = this.#arrow;
    if (!alignedArrowBatches(arrow)) {
      return 'unaligned';
    }
    this.#claimTransportSchema();
    return encodeArrowArenaTable(arrow, allocate);
  }

  /**
   * Copy the table into one block from `allocate` as a task input. A table
   * decoded from Arrow IPC copies its IPC bytes unchanged; any other table is
   * copied as {@link toArenaPacket} copies it.
   */
  toArenaInput(allocate: ArenaAllocator): ArrowArenaInput | 'unaligned' | null {
    const ipc = this.encodedArrow();
    if (ipc === null) {
      return this.toArenaPacket(allocate);
    }
    const allocation = allocate(ipc.byteLength);
    if (allocation === null) {
      return null;
    }
    allocation.bytes.set(ipc);
    return { ipc: { block: allocation.reference } };
  }

  /**
   * Decode the Arrow IPC stream in `bytes`, a block that {@link toArenaInput}
   * wrote, as the table that {@link fromArrowIPC} decoded from the same bytes.
   * The columns view `bytes`, which must stay valid while the table is read.
   */
  static fromArenaIPC(
    bytes: Uint8Array,
    meta: TableMeta,
    columnMeta: Readonly<Record<string, ColumnMeta>>,
  ): Table {
    const arrow = normalizeArrowTable(tableFromIPC(bytes, ARROW_READ_OPTIONS));
    return new Table(arrow, meta, columnMeta, meta.ordering);
  }

  /** Read the rows of an arena packet's block from `bytes` ({@link DeferredArrow.fromArenaBytes}). */
  static fromArenaBytes(
    table: ArrowArenaTable,
    bytes: Uint8Array,
    meta: TableMeta,
    columnMeta: Readonly<Record<string, ColumnMeta>>,
  ): Table {
    return new Table(DeferredArrow.fromArenaBytes(table, bytes), meta, columnMeta, meta.ordering);
  }

  static fromArrowPacket(
    packet: ArrowTablePacket,
    meta: TableMeta,
    columnMeta: Readonly<Record<string, ColumnMeta>>,
  ): Table {
    return new Table(DeferredArrow.fromPacket(packet), meta, columnMeta, meta.ordering);
  }

  /** Count backing bytes without publishing shared copies or constructing received readers. */
  bufferByteLength(): number {
    if (this.#data instanceof DeferredArrow) {
      return this.#data.bufferByteLength();
    }
    return arrowBufferByteLength(this.#data);
  }

  /** Restore metadata and schema immediately, and column readers only on data access. */
  static fromArrowBuffers(
    buffers: ArrowBufferTable,
    meta: TableMeta,
    columnMeta: Readonly<Record<string, ColumnMeta>>,
  ): Table {
    return new Table(DeferredArrow.fromBuffers(buffers), meta, columnMeta, meta.ordering);
  }

  /**
   * Describe this table for the in-memory planner (see
   * {@link inMemorySchemaOf}). Tables with equal fields and codecs share one
   * descriptor.
   */
  getSchema(): InMemorySchema {
    return (this.#inMemorySchema ??= inMemorySchemaOf(this.#data.schema.fields, this.columnMeta));
  }

  get names(): string[] {
    return this.#data.names;
  }

  /** Return the preferred name, appending underscores until it is absent from this table. */
  uniqueColumnName(preferred: string): string {
    const names = new Set(this.names);
    let candidate = preferred;
    while (names.has(candidate)) {
      candidate += '_';
    }
    return candidate;
  }

  get numRows(): number {
    return this.#data.numRows;
  }

  get numCols(): number {
    return this.#data.names.length;
  }

  /**
   * Field name/type pairs for each column, in schema order.
   */
  fields(): readonly TableField[] {
    return this.#data.schema.fields.map((field) => ({ name: field.name, type: field.type }));
  }

  hasColumn(name: string): boolean {
    return this.#arrow.getChild(name) != null;
  }

  /** The {@link Table.#columns} cache, created on first use. */
  #columnCache(): Map<string, Column> {
    return (this.#columns ??= new Map());
  }

  /**
   * Look up a column by name. Returns {@link Column} (our wrapper);
   * throws when no such column exists. The returned `Column.meta`
   * carries this table's per-column metadata for `name`, if any.
   *
   * Memoized: repeated calls for the same name return the same
   * {@link Column} instance (see {@link Table.#columns}).
   */
  getChild<T = unknown>(name: string): Column<T> {
    const cached = this.#columns?.get(name);
    if (cached) {
      return cached as Column<T>;
    }
    const child = this.#arrow.getChild(name) as ArrowColumn<T> | null;
    if (!child) {
      throw new Error(`Table.getChild: no column named "${name}"`);
    }
    const column = new Column<T>(child, this.columnMeta[name]);
    this.#columnCache().set(name, column as Column);
    return column;
  }

  /**
   * Like {@link Table.getChild} but returns `undefined` for missing
   * columns instead of throwing.
   */
  tryGetChild<T = unknown>(name: string): Column<T> | undefined {
    const cached = this.#columns?.get(name);
    if (cached) {
      return cached as Column<T>;
    }
    const child = this.#arrow.getChild(name) as ArrowColumn<T> | null;
    if (!child) {
      return undefined;
    }
    const column = new Column<T>(child, this.columnMeta[name]);
    this.#columnCache().set(name, column as Column);
    return column;
  }

  /**
   * Look up a column by schema position. Resolves to the same
   * memoized instance as {@link Table.getChild} for that column's
   * name (duplicate-named columns resolve by name, consistent with
   * the rest of the name-keyed metadata model).
   */
  getChildAt<T = unknown>(index: number): Column<T> {
    const field = this.#arrow.schema.fields[index];
    if (!field) {
      throw new RangeError(
        `Table.getChildAt: index ${index} out of bounds (numCols=${this.numCols})`,
      );
    }
    return this.getChild<T>(field.name);
  }

  row(index: number): Row {
    return new Row(this, index);
  }

  at(index: number): Row {
    return this.row(index);
  }

  *rows(): IterableIterator<Row> {
    const n = this.numRows;
    for (let i = 0; i < n; i += 1) {
      yield new Row(this, i);
    }
  }

  /**
   * Names of columns carrying a decoding codec (`meta.codec`).
   *
   * TODO: codec columns are fixed at construction (`columnMeta` is
   * readonly), so this could be precomputed once instead of rescanning
   * on every toRecords / toColumns / iterator call.
   */
  #codecColumns(): string[] {
    return this.names.filter((name) => this.columnMeta[name]?.codec);
  }

  /**
   * Materialize all rows as plain `Record<string, unknown>` objects.
   * Convenience for renderers that iterate row-wise; prefer
   * {@link Table.rows} for lazy access. Codec columns yield their
   * decoded (logical) values.
   *
   * A codec column is excluded from the base Arrow pass and overlaid
   * after: building it there materializes every raw cell only for the
   * overlay to replace it, which on a wide result costs more than the
   * rest of the call put together.
   */
  toRecords(): Record<string, unknown>[] {
    const codecColumns = this.#codecColumns();
    if (codecColumns.length === 0) {
      return this.#arrow.toArray() as Record<string, unknown>[];
    }
    const plain = this.names.filter((name) => !codecColumns.includes(name));
    // `select([])` yields a table with no rows, not rows with no
    // columns, so an all-codec table builds its record objects here.
    const records =
      plain.length === 0
        ? Array.from({ length: this.numRows }, () => ({}) as Record<string, unknown>)
        : (this.#arrow.select(plain).toArray() as Record<string, unknown>[]);
    for (const name of codecColumns) {
      const decoded = this.getChild(name).toArray();
      for (let r = 0; r < records.length; r += 1) {
        records[r][name] = decoded[r];
      }
    }
    return records;
  }

  /**
   * Materialize all columns as `Record<columnName, ValueArray>`. Codec
   * columns yield their decoded (logical) values.
   */
  toColumns(): Record<string, ReturnType<ArrowColumn<unknown>['toArray']>> {
    const cols = this.#arrow.toColumns() as Record<
      string,
      ReturnType<ArrowColumn<unknown>['toArray']>
    >;
    for (const name of this.#codecColumns()) {
      cols[name] = this.getChild(name).toArray();
    }
    return cols;
  }

  [Symbol.iterator](): Iterator<Record<string, unknown>> {
    if (this.#codecColumns().length === 0) {
      return this.#arrow[Symbol.iterator]();
    }
    return this.#decodedRecords();
  }

  /**
   * Like the fast `#arrow` row iterator, but overlays the decoded value
   * for each codec column. Reuses Flechette's row builder for all the
   * codec-less columns rather than rebuilding every cell through the
   * wrapper.
   */
  *#decodedRecords(): Generator<Record<string, unknown>> {
    const codecColumns = this.#codecColumns();
    const decoded = codecColumns.map((name) => this.getChild(name).toArray());
    let i = 0;
    for (const record of this.#arrow) {
      const row = record as Record<string, unknown>;
      for (let c = 0; c < codecColumns.length; c += 1) {
        row[codecColumns[c]] = decoded[c][i];
      }
      yield row;
      i += 1;
    }
  }

  /**
   * Return a new {@link Table} with `meta` overlaid onto the table-level
   * metadata. The rows are the same, so the table keeps its own
   * {@link ordering}; an `ordering` in `meta` is ignored.
   */
  withMeta(meta: Partial<TableMeta>): Table {
    return this.#withMeta(mergeMeta(this.meta, meta), this.ordering);
  }

  /** Share the rows with replacement metadata, without constructing deferred column readers. */
  replaceMetadata(meta: TableMeta, columnMeta: Readonly<Record<string, ColumnMeta>>): Table {
    if (columnMeta === this.columnMeta) {
      return this.#withMeta(meta, meta.ordering ?? NO_ORDERING);
    }
    return new Table(this.#data, meta, columnMeta, meta.ordering);
  }

  /**
   * Return a new {@link Table} whose rows are declared sorted by `ordering`.
   * The caller vouches for the order; keys after the first column this table
   * does not have are dropped.
   */
  withOrdering(ordering: readonly TableOrderKey[]): Table {
    return sameOrdering(ordering, this.ordering) ? this : this.#withMeta(this.meta, ordering);
  }

  #withMeta(meta: TableMeta, ordering: readonly TableOrderKey[]): Table {
    const next = new Table(this.#data, meta, this.columnMeta, ordering, this.#columnCache());
    next.#inMemorySchema = this.#inMemorySchema;
    return next;
  }

  /**
   * Return a new {@link Table} with its provenance {@link Table.source}
   * set or replaced. Sugar over {@link Table.withMeta} — `source` lives
   * on the table-level `meta`, so this is the single place that knows
   * where it's stored. Stamped by the engine on a freshly-executed
   * result; rebuilt into a `memory` node by combining operators.
   */
  withSource(source: TableSource | undefined): Table {
    return this.withMeta({ source });
  }

  /**
   * Return a new {@link Table} with its {@link TimeContext} set or
   * replaced. Sugar over {@link Table.withMeta} — `time` lives on the
   * table-level `meta`, so this is the single place that knows where it's
   * stored. Stamped by the query boundary on a result executed under a
   * window. Column pointers naming a column this table does not have are
   * pruned by the constructor, so a stamp cannot introduce a dangling one.
   */
  withTimeContext(time: TimeContext | undefined): Table {
    return this.withMeta({ time });
  }

  /**
   * Return a new {@link Table} with `meta` overlaid onto the existing
   * per-column metadata. Entries are merged per column; unaffected
   * columns keep their existing metadata. Drop a column's metadata by
   * passing `undefined` for its name.
   */
  withColumnMeta(meta: Record<string, ColumnMeta | undefined>): Table {
    const next: Record<string, ColumnMeta> = { ...this.columnMeta };
    for (const [name, value] of Object.entries(meta)) {
      if (value === undefined) {
        delete next[name];
      } else {
        next[name] = mergeMeta(next[name] ?? EMPTY_META, value);
      }
    }
    const table = new Table(this.#data, this.meta, next, this.ordering);
    // Forward wrappers for columns this call doesn't touch; columns
    // named in `meta` are re-wrapped lazily with their new metadata.
    this.#columns?.forEach((column, name) => {
      if (!(name in meta)) {
        table.#columnCache().set(name, column);
      }
    });
    // The schema reads each column's codec, so it carries over while no codec changes.
    if (Object.keys(meta).every((name) => next[name]?.codec === this.columnMeta[name]?.codec)) {
      table.#inMemorySchema = this.#inMemorySchema;
    }
    return table;
  }

  /**
   * Filter rows. `predicate` is either a per-row callable
   * (`(row, index) => boolean`) or a pre-built boolean column.
   * Null / falsy values drop the row (SQL `WHERE` semantics).
   *
   * For CEL-string predicates, evaluate the expression to a column
   * first via `evaluateCELColumn(compileCEL(expr), table)` (sync) or
   * `@expr/cel` (reactive) and feed the result here.
   */
  filter(predicate: FilterPredicate): Table {
    return filterTable(this, predicate);
  }

  select(names: readonly string[]): Table {
    return selectTable(this, names);
  }

  /**
   * Return a new table with the named columns removed. Names that
   * don't match any current column are silently ignored (matches
   * SQL `SELECT * EXCEPT (...)` semantics and avoids friction when
   * piping through transforms that may or may not preserve a column).
   */
  drop(names: readonly string[]): Table {
    const drop = new Set(names);
    const survivors = this.names.filter((n) => !drop.has(n));
    if (survivors.length === this.numCols) {
      return this;
    }
    return selectTable(this, survivors);
  }

  /**
   * Add new columns. Each entry is either a per-row callable
   * (`{ fn, type?, meta? }`) or a pre-built {@link Column}. See
   * {@link deriveTable} for full semantics.
   */
  derive(entries: Readonly<Record<string, DeriveEntry>>): Table {
    return deriveTable(this, entries);
  }

  /**
   * Replace existing columns in-place. Each entry's name must match
   * an existing column; the new value keeps the original schema
   * position. Use `map` for destructive transforms (null-fill, value
   * remap, type coercion); `derive` is strictly additive.
   */
  map(entries: Readonly<Record<string, DeriveEntry>>): Table {
    return mapTable(this, entries);
  }

  rename(mapping: Readonly<Record<string, string>>): Table {
    return renameTable(this, mapping);
  }

  orderby(keys: readonly (string | OrderbyKey)[]): Table {
    return orderbyTable(this, keys);
  }

  slice(start?: number, end?: number): Table {
    return sliceTable(this, start, end);
  }

  /**
   * Returns a table with rows at `indices`, in order, preserving table and
   * per-column metadata. `indices` may be a typed array. Indices outside
   * `[0, numRows)` produce null cells and make every output field nullable.
   * Indices in range that never decrease preserve {@link ordering}; otherwise
   * the result drops it.
   */
  take(indices: ArrayLike<number>): Table {
    const schema = this.#arrow.schema;
    const numRows = this.numRows;
    let introducesNulls = false;
    let increasing = true;
    for (let i = 0; i < indices.length; i += 1) {
      const index = indices[i]!;
      if (index < 0 || index >= numRows) {
        introducesNulls = true;
      } else if (i > 0 && index < indices[i - 1]!) {
        increasing = false;
      }
    }
    // TODO: this rebuilds every column from raw physical values, so a
    // codec column's already-decoded cells (for the surviving rows) are
    // re-decoded lazily on next read. For a column whose wrapper holds a
    // populated decode cache, the kept-index decoded values could be
    // gathered into the output's cache instead of re-decoding from raw.
    return Table.fromArrow(
      new FlechetteTable(
        introducesNulls
          ? { ...schema, fields: schema.fields.map((field) => ({ ...field, nullable: true })) }
          : schema,
        takeColumns(this.#arrow, indices).map(([, column]) => column),
      ),
      this.meta,
      this.columnMeta,
      increasing && !introducesNulls ? this.ordering : NO_ORDERING,
    );
  }

  /**
   * Returns this table with the nullability of each named field set to the
   * corresponding value. Unnamed fields retain their nullability. Columns,
   * metadata, and ordering are preserved. Throws a `TypeError` if a field
   * declared not nullable contains nulls.
   */
  withNullability(nullable: Readonly<Record<string, boolean>>): Table {
    const arrow = this.#arrow;
    const { schema } = arrow;
    let changed = false;
    const fields = schema.fields.map((field) => {
      const declared = nullable[field.name];
      if (declared === undefined || declared === field.nullable) {
        return field;
      }
      if (!declared && arrow.getChild(field.name).nullCount > 0) {
        throw new TypeError(`Column "${field.name}" holds nulls, so its field must be nullable.`);
      }
      changed = true;
      return { ...field, nullable: declared };
    });
    if (!changed) {
      return this;
    }
    return Table.fromArrow(
      new FlechetteTable({ ...schema, fields }, arrow.children),
      this.meta,
      this.columnMeta,
      this.ordering,
    );
  }

  dedupe(keys?: readonly string[]): Table {
    return dedupeTable(this, keys);
  }

  cross(other: Table): Table {
    return crossTable(this, other);
  }

  joinLeft(other: Table, on: JoinKeys): Table {
    return joinLeftTable(this, other, on);
  }

  /**
   * Append additional columns to this table. Each entry is a
   * `[name, Column]` pair; pass our {@link Column} (preferred — its
   * {@link Column.meta} is propagated onto the new table's column
   * metadata) or a Flechette {@link ArrowColumn} (legacy raw-Arrow
   * producers; appended without metadata).
   */
  append<T = unknown>(...columns: [name: string, column: Column<T> | ArrowColumn<T>][]): Table {
    const out: [string, Column][] = this.#arrow.schema.fields.map((field): [string, Column] => [
      field.name,
      this.getChild(field.name),
    ]);
    for (const [name, col] of columns) {
      out.push([name, col instanceof Column ? (col as Column) : new Column(col)]);
    }
    return Table.fromColumns(out, this.meta, this.ordering);
  }

  /**
   * Create a Table from plain column arrays.
   *
   * Columns absent from `options.types` must contain one primitive value kind,
   * with null or undefined cells allowed. Pass a partial `options.types` map
   * when selected columns need another Arrow representation.
   */
  static fromArrays(columns: Record<string, unknown[]>, options: TableCreateOptions = {}): Table {
    const builderOptions = arrowColumnBuilderOptions(options);
    const cols: [string, ArrowColumn<unknown>][] = Object.entries(columns).map(
      ([name, values]): [string, ArrowColumn<unknown>] => {
        const codecSpec = options.columnMeta?.[name]?.codec;
        if (codecSpec) {
          const { codec, config } = resolveCodecSpec(codecSpec);
          const encoded = codec.name === 'json' ? encodedJsonColumn(values, builderOptions) : null;
          if (encoded !== null) {
            return [name, encoded];
          }
          return [
            name,
            columnFromArray(
              encodeColumnValues(codec, values, config),
              codec.canonicalPhysicalType,
              builderOptions,
            ),
          ];
        }
        const type = options.types?.[name];
        if (type) {
          return [name, columnFromArray(values, type, builderOptions)];
        }
        return [name, primitiveColumn(name, values, builderOptions)];
      },
    );
    return Table.fromArrow(tableFromColumns(cols), undefined, options.columnMeta);
  }

  /**
   * Create a Table from records.
   *
   * Same type-handling rules as {@link Table.fromArrays}. Documents may
   * have heterogeneous keys; missing keys are inserted as `null`.
   */
  static fromDocuments(
    documents: Record<string, unknown>[],
    options: TableCreateOptions = {},
  ): Table {
    const columns = new Map<string, unknown[]>();
    documents.forEach((doc, rowIdx) => {
      for (const key of Object.keys(doc)) {
        if (!columns.has(key)) {
          columns.set(key, new Array(rowIdx).fill(null));
        }
      }
      for (const [key, values] of columns) {
        values.push(key in doc ? doc[key] : null);
      }
    });
    return Table.fromArrays(Object.fromEntries(columns), options);
  }

  /**
   * Build a {@link Table} from Noemata {@link Column} wrappers, in the given
   * order. Per-column metadata comes from each {@link Column.meta}; `meta`
   * supplies table-level metadata, and `ordering` the row order (see
   * {@link Table.ordering}).
   *
   * Unlike {@link Table.fromArrow} / {@link Table.fromArrays}, this
   * preserves wrapper identity: each passed {@link Column} survives
   * into the new table's lookup cache, so {@link Table.getChild}
   * returns the same instance (and any state it carries — e.g. a
   * decode cache — is reused). Column-preserving operators route their
   * pass-through columns through here: `select`, `rename`, `drop`,
   * `map` (non-replaced columns), and `derive`/`append` (existing columns).
   * Row-transforming operators (`filter`, `orderby`, `dedupe`, `slice`,
   * `take`) rebuild every column, so they have no identity to forward and
   * don't use this.
   */
  static fromColumns(
    entries: readonly (readonly [name: string, column: Column])[],
    meta?: TableMeta,
    ordering?: readonly TableOrderKey[],
  ): Table {
    const columnMeta: Record<string, ColumnMeta> = {};
    const cols: [string, ArrowColumn<unknown>][] = entries.map(([name, column]) => {
      if (column.meta !== EMPTY_META) {
        columnMeta[name] = column.meta;
      }
      return [name, column.toArrow()];
    });
    const table = Table.fromArrow(tableFromColumns(cols), meta, columnMeta, ordering);
    for (const [name, column] of entries) {
      // Seed the wrapper cache only where Arrow identity survived:
      // `fromArrow` may rebuild a column (date normalization), in which
      // case the original wrapper no longer matches the stored data and
      // must be re-created lazily.
      if (table.#arrow.getChild(name) === column.toArrow()) {
        table.#columnCache().set(name, column);
      }
    }
    return table;
  }

  /**
   * Wrap an existing Flechette {@link ArrowTable}, whose rows are sorted by
   * `ordering` when the caller passes it (see {@link Table.ordering}).
   */
  static fromArrow(
    arrow: ArrowTable,
    meta?: TableMeta,
    columnMeta?: Readonly<Record<string, ColumnMeta>>,
    ordering?: readonly TableOrderKey[],
  ): Table {
    return new Table(normalizeArrowTable(arrow), meta, columnMeta, ordering);
  }

  /** Decode Arrow IPC and retain its bytes for subsequent IPC serialization. */
  static fromArrowIPC(bytes: Uint8Array | ArrayBuffer): Table {
    const owned = ownedBytes(bytes);
    return new Table(
      DeferredArrow.decoded(normalizeArrowTable(tableFromIPC(owned, ARROW_READ_OPTIONS)), owned),
    );
  }
}

/** Build a Flechette column from values of one primitive kind. */
function primitiveColumn(
  name: string,
  values: unknown[],
  options: Parameters<typeof columnFromArray>[2],
): ArrowColumn<unknown> {
  let kind: 'number' | 'string' | 'boolean' | 'bigint' | 'date' | undefined;
  for (const value of values) {
    if (value === null || value === undefined) {
      continue;
    }
    let observed: typeof kind;
    if (typeof value === 'number') {
      observed = 'number';
    } else if (typeof value === 'string') {
      observed = 'string';
    } else if (typeof value === 'boolean') {
      observed = 'boolean';
    } else if (typeof value === 'bigint') {
      observed = 'bigint';
    } else if (value instanceof Date) {
      observed = 'date';
    }
    if (!observed) {
      const description = Array.isArray(value)
        ? 'array'
        : ((value as object).constructor?.name ?? typeof value);
      throw new Error(
        `Table.fromArrays: column "${name}" contains a non-primitive value (${description}). Pass an explicit \`types\` entry.`,
      );
    }
    if (kind === undefined) {
      kind = observed;
    } else if (kind !== observed) {
      throw new Error(
        `Table.fromArrays: column "${name}" mixes ${kind} and ${observed} values. Pass an explicit \`types\` entry.`,
      );
    }
  }
  return columnFromArray(values, kind === 'string' ? utf8() : undefined, options);
}

/**
 * The one shape every table's columns take, however they were built or
 * decoded: millisecond timestamps and aligned record batches. Any combining
 * operator (derive/map/append/join/cross/rollup/unnest, the in-memory plan) can
 * leave columns on mismatched record-batch boundaries, which crashes row-wise
 * reads. Returns the input when it already conforms.
 */
export function normalizeArrowTable(arrow: ArrowTable): ArrowTable {
  const normalized = alignArrowBatches(normalizeArrowDates(arrow));
  for (const field of normalized.schema.fields) {
    if (field.type.typeId === Type.Date) {
      throw new Error(`Field ${field.name} is not of type millisecond`);
    }
  }
  return normalized;
}

/** Keep retained IPC on an ordinary buffer; copy shared input bytes. */
function ownedBytes(bytes: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  if (bytes instanceof ArrayBuffer) {
    return new Uint8Array(bytes);
  }
  const { buffer } = bytes;
  return buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);
}

/**
 * The entries of `columnMeta` for columns in `names`, in `names` order,
 * without empty entries. Returns `columnMeta` itself when it already has
 * exactly those entries in that order.
 */
function prunedColumnMeta(
  columnMeta: Readonly<Record<string, ColumnMeta>>,
  names: readonly string[],
): Readonly<Record<string, ColumnMeta>> {
  if (columnMeta === EMPTY_COLUMN_META || isPrunedColumnMeta(columnMeta, names)) {
    return columnMeta;
  }
  let pruned: Record<string, ColumnMeta> | undefined;
  for (const name of names) {
    const meta = Object.hasOwn(columnMeta, name) ? columnMeta[name] : undefined;
    if (meta && meta !== EMPTY_META) {
      (pruned ??= {})[name] = meta;
    }
  }
  return pruned ?? EMPTY_COLUMN_META;
}

/** Whether every entry of `columnMeta` is non-empty and names a column of `names`, in `names` order. */
function isPrunedColumnMeta(
  columnMeta: Readonly<Record<string, ColumnMeta>>,
  names: readonly string[],
): boolean {
  let next = 0;
  for (const name in columnMeta) {
    if (!Object.hasOwn(columnMeta, name)) {
      continue;
    }
    const meta = columnMeta[name];
    if (!meta || meta === EMPTY_META) {
      return false;
    }
    while (next < names.length && names[next] !== name) {
      next += 1;
    }
    if (next === names.length) {
      return false;
    }
    next += 1;
  }
  return true;
}

/**
 * `meta` with `ordering` trimmed to the columns in `names` as its `ordering`
 * key, and without the key when no key survives.
 */
function withOrderingMeta(
  meta: TableMeta,
  ordering: readonly TableOrderKey[],
  names: readonly string[],
): TableMeta {
  if (ordering.length === 0 && meta.ordering === undefined) {
    return meta;
  }
  const kept = orderingPrefix(ordering, (column) => names.includes(column));
  if (kept.length === 0) {
    if (meta.ordering === undefined) {
      return meta;
    }
    const { ordering: _dropped, ...rest } = meta;
    return rest;
  }
  return meta.ordering === kept ? meta : { ...meta, ordering: kept };
}
