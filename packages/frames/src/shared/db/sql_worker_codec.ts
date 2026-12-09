import type { InMemoryLiteral, QueryPlanRemote } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlanHandle } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { transferableArrowPacket } from '@noemata/table/arrow_transport.ts';
import { canShareArrowBuffers } from '@noemata/table/arrow_transport_storage.ts';
import type { ArenaReference } from '@noemata/table/arena_reader.ts';
import type {
  ArrowArenaInput,
  ArrowArenaPacket,
  ArrowTablePacket,
} from '@noemata/table/arrow_transport_types.ts';
import type { ColumnMeta, TableMeta } from '@noemata/table/value_meta.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import type { SQLWireTable, SQLWorkerOutput, SQLWorkerResultSpill } from './sql_worker_types.ts';

/*
 * Each task and result uses one array to reduce structured-clone overhead.
 *
 * Task: the plan ID and the plan buffer of a bound plan, the parameter
 * count, the parameters, the result block, then a name and an input table
 * for each input. Result block: the segment, offset, length and generation
 * of the block that the main thread allocated for the result; or `null`.
 * Result: a result table, then the result spill reason or `null`, followed
 * for `no_block` and `overflow` by the bytes the result needs in the arena
 * (0 when they were not measured); or REFUSED, the refusal's
 * keyword and reason, the number of dialect refusal keywords, and each
 * keyword, which is the result of a statement task that a worker refused
 * (`statement_execute_codec.ts`).
 *
 * A table's data is in a packet or an arena block.
 * Packet: PACKET and the packet.
 * Arena block: ARENA, schema ID, schema buffer, the block's segment, offset,
 * length and generation, metadata length, row count, the number of schema
 * metadata entries, and each entry's key and value. NO_METADATA takes the
 * place of the number of entries for a schema without metadata.
 * Arrow IPC in an arena block, for an input only: IPC and the block's
 * segment, offset, length and generation.
 *
 * Input table: the data, the table metadata's keys, the number of columns with
 * metadata, and each column's name and metadata keys. Metadata keys: the
 * number of keys, then each key, followed by a metadata value for the keys
 * the worker reads to compute rows: `time` and `ordering` of the table, and
 * `codec` of a column.
 * Result table: the data, the result metadata of the table, the number of
 * columns with metadata, and each column's name and result metadata.
 * Result metadata: OWN and a metadata value; or INPUT, the input's position in
 * the task, for a column the input column's name, and the derived keys.
 * Derived keys: KEPT for metadata equal to the input's; or DERIVED, the number
 * of keys, then each key followed by KEPT or by OWN and a metadata value.
 * Table encoded with `encodeSQLTable`: the data, the table metadata as a
 * metadata value, and the column metadata as a metadata value.
 *
 * Metadata value: VALUE and the value; OBJECT, the number of properties, and
 * each key and metadata value; ARRAY, the length, and each element; or MAP,
 * the size, and each key and value as metadata values.
 */
const PACKET = 0;
const ARENA = 1;
const IPC = 2;
const REFUSED = 3;

const VALUE = 0;
const OBJECT = 1;
const ARRAY = 2;
const MAP = 3;

/** Result metadata that derives from input metadata. */
const INPUT = 0;
/** Result metadata, or the value of a key, that the worker sends in full. */
const OWN = 1;
/** Result metadata, or the value of a key, that equals the input's. */
const KEPT = 2;
/** Result metadata that differs from the input's in some keys. */
const DERIVED = 3;

/**
 * Maximum depth of plain objects, arrays, and Maps encoded as slots. Deeper
 * values are cloned directly, which bounds slot expansion.
 */
const METADATA_LEVELS = 4;

/** The first of the four block slots of a table in an arena block. */
const ARENA_BLOCK = 3;
const NO_METADATA = -1;

const NO_COLUMN_META: Readonly<Record<string, ColumnMeta>> = Object.freeze({});

/**
 * The input metadata object that a worker's metadata object derives from.
 * Operators copy metadata objects with their symbol keys, so the result's
 * metadata identifies its input.
 */
interface TableOrigin {
  /** The input's position in the task. */
  readonly index: number;
  /** The metadata object the worker built for the input. */
  readonly received: Readonly<Record<string, unknown>>;
}

interface ColumnOrigin extends TableOrigin {
  readonly column: string;
}

const TABLE_ORIGIN = Symbol('TableOrigin');
const COLUMN_ORIGIN = Symbol('ColumnOrigin');

type WorkerTableMeta = TableMeta & { [TABLE_ORIGIN]?: TableOrigin };
type WorkerColumnMeta = ColumnMeta & { [COLUMN_ORIGIN]?: ColumnOrigin };

/** The table metadata keys whose values the worker reads to compute rows. */
const readsTableKey = (key: string) => key === 'time' || key === 'ordering';
/** The column metadata keys whose values the worker reads to compute rows. */
const readsColumnKey = (key: string) => key === 'codec';

/**
 * Returns the input table at `index` in a task's message order. The main
 * thread reads result metadata that derives from input metadata from it.
 */
export type SQLTaskInput = (index: number) => Table;

function appendValue(out: unknown[], value: unknown, levels: number): void {
  if (typeof value !== 'object' || value === null || levels === 0) {
    out.push(VALUE, value);
    return;
  }
  if (Array.isArray(value)) {
    out.push(ARRAY, value.length);
    for (let index = 0; index < value.length; index++) {
      appendValue(out, value[index], levels - 1);
    }
    return;
  }
  if (value instanceof Map) {
    out.push(MAP, value.size);
    for (const [key, entry] of value) {
      appendValue(out, key, levels - 1);
      appendValue(out, entry, levels - 1);
    }
    return;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    out.push(VALUE, value);
    return;
  }
  const record = value as Record<string, unknown>;
  out.push(OBJECT, 0);
  const count = out.length - 1;
  let properties = 0;
  for (const key in record) {
    out.push(key);
    appendValue(out, record[key], levels - 1);
    properties++;
  }
  out[count] = properties;
}

/**
 * Appends table metadata. The provenance tree is cloned directly because its
 * nodes can share inputs.
 */
function appendMeta(out: unknown[], meta: TableMeta): void {
  out.push(OBJECT, 0);
  const count = out.length - 1;
  let properties = 0;
  for (const key in meta) {
    out.push(key);
    if (key === 'source') {
      out.push(VALUE, meta.source);
    } else {
      appendValue(out, meta[key], METADATA_LEVELS - 1);
    }
    properties++;
  }
  out[count] = properties;
}

function appendArenaPacket(out: unknown[], packet: ArrowArenaPacket): void {
  const { schema, schema_metadata, block, metadata_length, num_rows } = packet.arena;
  out.push(
    ARENA,
    schema.schema_id,
    schema.buffer,
    block.segment,
    block.offset,
    block.length,
    block.generation,
    metadata_length,
    num_rows,
  );
  if (schema_metadata == null || schema_metadata.size === 0) {
    // The receiver reuses its cached schema object for a table without schema metadata.
    out.push(NO_METADATA);
  } else {
    out.push(schema_metadata.size);
    for (const [key, value] of schema_metadata) {
      out.push(key, value);
    }
  }
}

/**
 * Appends the keys of `meta`, and the values of the keys that `reads` accepts.
 * The worker sees the same keys as this thread, so an operator that drops a
 * key drops it on both.
 */
function appendKeys(
  out: unknown[],
  meta: Readonly<Record<string, unknown>>,
  reads: (key: string) => boolean,
): void {
  out.push(0);
  const count = out.length - 1;
  let keys = 0;
  for (const key in meta) {
    out.push(key);
    if (reads(key)) {
      appendValue(out, meta[key], METADATA_LEVELS);
    }
    keys++;
  }
  out[count] = keys;
}

function appendInputMeta(out: unknown[], table: Table): void {
  const { meta, columnMeta } = table;
  appendKeys(out, meta, readsTableKey);
  out.push(0);
  const count = out.length - 1;
  let columns = 0;
  for (const name in columnMeta) {
    out.push(name);
    appendKeys(out, columnMeta[name]!, readsColumnKey);
    columns++;
  }
  out[count] = columns;
}

/** Appends `table` with its published columns as a task input. */
export function appendSQLInput(out: unknown[], table: Table): void {
  out.push(PACKET, table.toArrowPacket(true));
  appendInputMeta(out, table);
}

/** Appends a task input whose bytes are published in `packet`. */
export function appendSQLArenaInput(out: unknown[], table: Table, packet: ArrowArenaInput): void {
  if ('ipc' in packet) {
    const { block } = packet.ipc;
    out.push(IPC, block.segment, block.offset, block.length, block.generation);
  } else {
    appendArenaPacket(out, packet);
  }
  appendInputMeta(out, table);
}

/**
 * Starts the task message of a plan its builder bound; append each input's
 * name and table to the returned array.
 */
export function encodeSQLBoundTask(
  plan: SharedInMemoryPlanHandle,
  parameters: readonly InMemoryLiteral[],
): unknown[] {
  const out: unknown[] = [plan.plan_id, plan.buffer];
  appendParameters(out, parameters);
  return out;
}

/**
 * Appends the result block of a task, or `null` for a task without one. The
 * worker writes its result into the block when the result fits.
 */
export function appendSQLResultBlock(out: unknown[], block: ArenaReference | null): void {
  if (block === null) {
    out.push(null);
  } else {
    out.push(block.segment, block.offset, block.length, block.generation);
  }
}

function appendParameters(out: unknown[], parameters: readonly InMemoryLiteral[]): void {
  out.push(parameters.length);
  for (let index = 0; index < parameters.length; index++) {
    out.push(parameters[index]);
  }
}

/**
 * Appends the keys of `meta`, which derives from `received`. A key whose value
 * is the received value is read from the input on this thread.
 */
function appendDerived(
  out: unknown[],
  meta: Readonly<Record<string, unknown>>,
  received: Readonly<Record<string, unknown>>,
): void {
  if (meta === received) {
    out.push(KEPT);
    return;
  }
  out.push(DERIVED, 0);
  const count = out.length - 1;
  let keys = 0;
  for (const key in meta) {
    out.push(key);
    const value = meta[key];
    if (Object.hasOwn(received, key) && value === received[key]) {
      out.push(KEPT);
    } else if (key === 'source') {
      // See appendMeta.
      out.push(OWN, VALUE, value);
    } else {
      out.push(OWN);
      appendValue(out, value, METADATA_LEVELS);
    }
    keys++;
  }
  out[count] = keys;
}

/**
 * Appends the metadata of a worker result. Metadata that derives from an input
 * is sent as the input's position and the keys that differ from the input's.
 * The worker receives placeholder `undefined` values for the keys it does not
 * read, so a key that an operator sets to `undefined` is read from the input.
 */
function appendResultMeta(out: unknown[], table: Table): void {
  const meta: WorkerTableMeta = table.meta;
  const origin = meta[TABLE_ORIGIN];
  if (origin === undefined) {
    out.push(OWN);
    appendMeta(out, meta);
  } else {
    out.push(INPUT, origin.index);
    appendDerived(out, meta, origin.received);
  }
  const { columnMeta } = table;
  out.push(0);
  const count = out.length - 1;
  let columns = 0;
  for (const name in columnMeta) {
    const column: WorkerColumnMeta = columnMeta[name]!;
    const from = column[COLUMN_ORIGIN];
    out.push(name);
    if (from === undefined) {
      out.push(OWN);
      appendValue(out, column, METADATA_LEVELS);
    } else {
      out.push(INPUT, from.index, from.column);
      appendDerived(out, column, from.received);
    }
    columns++;
  }
  out[count] = columns;
}

/** Publishes immutable columns with their metadata. */
export function encodeSQLTable(table: Table): SQLWireTable {
  const out: unknown[] = [PACKET, table.toArrowPacket(true)];
  appendMeta(out, table.meta);
  appendValue(out, table.columnMeta, METADATA_LEVELS);
  return out;
}

function packetResult(
  table: Table,
  packet: ArrowTablePacket,
  spill: SQLWorkerResultSpill | null,
  needed: number | null,
): { value: SQLWorkerOutput; transferList: ArrayBuffer[] } {
  const out: unknown[] = [PACKET, packet];
  appendResultMeta(out, table);
  out.push(spill);
  if (needed !== null) {
    out.push(needed);
  }
  return { value: out, transferList: transferableArrowPacket(packet) };
}

/** Publish immutable results in shared storage so later tasks can reuse them without another copy. */
export function encodeSQLResult(table: Table): {
  value: SQLWorkerOutput;
  transferList: ArrayBuffer[];
} {
  // Transferable packets need fresh owned storage; detaching a cached packet would break reuse.
  return packetResult(table, table.toArrowPacket(canShareArrowBuffers()), null, null);
}

/**
 * Encode a result that references none of its input buffers, for a worker
 * whose inputs may be arena views that are valid only during the task.
 * `needed` is the bytes that the result needs in the arena for a `no_block`
 * or `overflow` spill, 0 when they were not measured, and `null` for an
 * `unaligned` spill.
 */
export function encodeCopiedSQLResult(
  table: Table,
  spill: SQLWorkerResultSpill,
  needed: number | null,
): { value: SQLWorkerOutput; transferList: ArrayBuffer[] } {
  return packetResult(table, table.toCopiedArrowPacket(canShareArrowBuffers()), spill, needed);
}

/** Encode a result whose bytes are in the task's result block, as `packet` describes them. */
export function encodeSQLArenaResult(table: Table, packet: ArrowArenaPacket): SQLWorkerOutput {
  const out: unknown[] = [];
  appendArenaPacket(out, packet);
  appendResultMeta(out, table);
  out.push(null);
  return out;
}

/** Encode the executor's refusal of a task, which runs the statement in the database. */
export function encodeSQLRefusal(remote: QueryPlanRemote): SQLWorkerOutput {
  const out: unknown[] = [REFUSED, remote.keyword, remote.reason, remote.refusals.length];
  for (const refusal of remote.refusals) {
    out.push(refusal);
  }
  return out;
}

/** Returns the table packet at the start of `wire`, or `null` when an arena block holds the table. */
export function sqlTablePacket(wire: SQLWireTable): ArrowTablePacket | null {
  return wire[0] === PACKET ? (wire[1] as ArrowTablePacket) : null;
}

/** Returns the part of the task's result block that `output` holds, or `null` when a packet holds the result. */
export function sqlResultBlock(output: SQLWorkerOutput): ArenaReference | null {
  return output[0] === ARENA ? blockAt(output, ARENA_BLOCK) : null;
}

function blockAt(values: readonly unknown[], at: number): ArenaReference {
  return {
    segment: values[at] as number,
    offset: values[at + 1] as number,
    length: values[at + 2] as number,
    generation: values[at + 3] as number,
  };
}

/** Decodes a table that {@link encodeSQLTable} encoded, with deferred column readers. */
export function decodeSQLTable(wire: SQLWireTable): Table {
  const reader = new SQLWireReader(wire);
  if (reader.arenaPacket() !== null) {
    throw new WorkerPoolError('Expected a table in a packet');
  }
  return reader.packetTable();
}

/** Sets `record[key]`, including a key named `__proto__`, which assignment would treat as the prototype. */
function setProperty(record: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(record, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    record[key] = value;
  }
}

/** Reads the slots of a task or result message in order. */
export class SQLWireReader {
  readonly #values: readonly unknown[];
  #at: number;

  /** Reads `values` from the slot `at`, which a message with other values before its slots names. */
  constructor(values: readonly unknown[], at = 0) {
    this.#values = values;
    this.#at = at;
  }

  /** Whether every slot was read. */
  get done(): boolean {
    return this.#at >= this.#values.length;
  }

  /** The handle of the bound plan at the start of a task. */
  boundPlan(): SharedInMemoryPlanHandle {
    const values = this.#values;
    const at = this.#at;
    this.#at = at + 2;
    return { plan_id: values[at] as string, buffer: values[at + 1] as ArrayBufferLike };
  }

  /** The parameter values that follow a task's plan. */
  parameters(): InMemoryLiteral[] {
    const values = this.#values;
    const count = values[this.#at++] as number;
    const parameters = new Array<InMemoryLiteral>(count);
    for (let index = 0; index < count; index++) {
      parameters[index] = values[this.#at++] as InMemoryLiteral;
    }
    return parameters;
  }

  /** The name of the next input table in a task. */
  name(): string {
    return this.#values[this.#at++] as string;
  }

  /** The refusal at the start of a result, or `null` for a result table. */
  refusal(): QueryPlanRemote | null {
    const values = this.#values;
    const at = this.#at;
    if (values[at] !== REFUSED) {
      return null;
    }
    const count = values[at + 3] as number;
    this.#at = at + 4 + count;
    return {
      keyword: values[at + 1] as QueryPlanRemote['keyword'],
      reason: values[at + 2] as string,
      refusals: values.slice(at + 4, at + 4 + count) as string[],
    };
  }

  /** The result block that follows a task's parameters, or `null` when the task names none. */
  resultBlock(): ArenaReference | null {
    const values = this.#values;
    if (values[this.#at] === null) {
      this.#at++;
      return null;
    }
    const block = blockAt(values, this.#at);
    this.#at += 4;
    return block;
  }

  /** The spill reason after a result table. */
  spill(): SQLWorkerResultSpill | null {
    return this.#values[this.#at++] as SQLWorkerResultSpill | null;
  }

  /**
   * The bytes that a result needs in the arena, after a `no_block` or
   * `overflow` {@link spill}; 0 when the worker did not measure them.
   */
  needed(): number {
    return this.#values[this.#at++] as number;
  }

  /**
   * Reads the arena reference for the next task input. Pass a non-null result
   * and its block bytes to {@link inputArenaTable}; when this method returns
   * `null`, read the input packet with {@link inputPacketTable}.
   */
  inputArena(): ArrowArenaInput | null {
    const values = this.#values;
    const at = this.#at;
    if (values[at] !== IPC) {
      return this.arenaPacket();
    }
    this.#at = at + 5;
    return { ipc: { block: blockAt(values, at + 1) } };
  }

  /**
   * Starts reading a table. Returns the packet of a table in an arena block,
   * to pass to an arena table reader with the block's bytes, or `null` for a
   * table in a packet, which a packet table reader reads.
   */
  arenaPacket(): ArrowArenaPacket | null {
    const values = this.#values;
    let at = this.#at;
    if (values[at] !== ARENA) {
      this.#at = at + 1;
      return null;
    }
    const schema = {
      schema_id: values[at + 1] as string,
      buffer: values[at + 2] as ArrayBufferLike,
    };
    const block = blockAt(values, at + ARENA_BLOCK);
    const metadata_length = values[at + 7] as number;
    const num_rows = values[at + 8] as number;
    const entries = values[at + 9] as number;
    at += 10;
    let schema_metadata: Map<string, string> | null = null;
    if (entries !== NO_METADATA) {
      schema_metadata = new Map();
      for (let index = 0; index < entries; index++) {
        schema_metadata.set(values[at] as string, values[at + 1] as string);
        at += 2;
      }
    }
    this.#at = at;
    return { arena: { schema, schema_metadata, block, metadata_length, num_rows } };
  }

  /** Decodes the input at `index` of a task from `packet` and its arena bytes. */
  inputArenaTable(packet: ArrowArenaInput, bytes: Uint8Array, index: number): Table {
    const meta = this.#inputMeta(index);
    const columnMeta = this.#inputColumnMeta(index);
    return 'ipc' in packet
      ? Table.fromArenaIPC(bytes, meta, columnMeta)
      : Table.fromArenaBytes(packet.arena, bytes, meta, columnMeta);
  }

  /** The input at `index` of a task in a packet, after {@link inputArena} returned `null`. */
  inputPacketTable(index: number): Table {
    const packet = this.#values[this.#at++] as ArrowTablePacket;
    const meta = this.#inputMeta(index);
    return Table.fromArrowPacket(packet, meta, this.#inputColumnMeta(index));
  }

  /** Decodes a result from `packet` and its arena bytes, with metadata from `inputs`. */
  resultArenaTable(packet: ArrowArenaPacket, bytes: Uint8Array, inputs: SQLTaskInput): Table {
    const meta = this.#resultMeta(inputs);
    return Table.fromArenaBytes(packet.arena, bytes, meta, this.#resultColumnMeta(inputs));
  }

  /** The result in a packet after {@link arenaPacket} returned `null`, with metadata from `inputs`. */
  resultPacketTable(inputs: SQLTaskInput): Table {
    const packet = this.#values[this.#at++] as ArrowTablePacket;
    const meta = this.#resultMeta(inputs);
    return Table.fromArrowPacket(packet, meta, this.#resultColumnMeta(inputs));
  }

  /** The table that {@link encodeSQLTable} encoded, after {@link arenaPacket} returned `null`. */
  packetTable(): Table {
    const packet = this.#values[this.#at++] as ArrowTablePacket;
    const meta = this.#value() as TableMeta;
    const columnMeta = this.#value() as Readonly<Record<string, ColumnMeta>>;
    return Table.fromArrowPacket(packet, meta, columnMeta);
  }

  /** Metadata with the keys that {@link appendKeys} wrote and `undefined` for unsent values. */
  #received(reads: (key: string) => boolean): Record<string, unknown> {
    const values = this.#values;
    const count = values[this.#at++] as number;
    const record: Record<string, unknown> = {};
    for (let entry = 0; entry < count; entry++) {
      const key = values[this.#at++] as string;
      setProperty(record, key, reads(key) ? this.#value() : undefined);
    }
    return record;
  }

  #inputMeta(index: number): TableMeta {
    const meta: WorkerTableMeta = this.#received(readsTableKey);
    meta[TABLE_ORIGIN] = { index, received: meta };
    return meta;
  }

  #inputColumnMeta(index: number): Readonly<Record<string, ColumnMeta>> {
    const count = this.#values[this.#at++] as number;
    if (count === 0) {
      return NO_COLUMN_META;
    }
    const columnMeta: Record<string, ColumnMeta> = {};
    for (let entry = 0; entry < count; entry++) {
      const column = this.#values[this.#at++] as string;
      const meta: WorkerColumnMeta = this.#received(readsColumnKey);
      meta[COLUMN_ORIGIN] = { index, column, received: meta };
      setProperty(columnMeta, column, meta);
    }
    return columnMeta;
  }

  /** Metadata that derives from `base`, with the keys that {@link appendDerived} wrote. */
  #derived<Meta extends object>(base: Meta): Meta {
    const values = this.#values;
    if (values[this.#at++] === KEPT) {
      return base;
    }
    const count = values[this.#at++] as number;
    const record: Record<string, unknown> = {};
    for (let entry = 0; entry < count; entry++) {
      const key = values[this.#at++] as string;
      const value =
        values[this.#at++] === KEPT ? (base as Record<string, unknown>)[key] : this.#value();
      setProperty(record, key, value);
    }
    return record as Meta;
  }

  #resultMeta(inputs: SQLTaskInput): TableMeta {
    const values = this.#values;
    if (values[this.#at++] === OWN) {
      return this.#value() as TableMeta;
    }
    return this.#derived(inputs(values[this.#at++] as number).meta);
  }

  #resultColumnMeta(inputs: SQLTaskInput): Readonly<Record<string, ColumnMeta>> {
    const values = this.#values;
    const count = values[this.#at++] as number;
    if (count === 0) {
      return NO_COLUMN_META;
    }
    const columnMeta: Record<string, ColumnMeta> = {};
    for (let entry = 0; entry < count; entry++) {
      const name = values[this.#at++] as string;
      if (values[this.#at++] === OWN) {
        setProperty(columnMeta, name, this.#value());
        continue;
      }
      const index = values[this.#at++] as number;
      const column = values[this.#at++] as string;
      const input = inputs(index).columnMeta;
      const base = Object.hasOwn(input, column) ? input[column] : undefined;
      if (base === undefined) {
        throw new WorkerPoolError(`SQL result column ${name} derives from missing metadata`);
      }
      setProperty(columnMeta, name, this.#derived(base));
    }
    return columnMeta;
  }

  #value(): unknown {
    const values = this.#values;
    const tag = values[this.#at++];
    if (tag === VALUE) {
      return values[this.#at++];
    }
    const count = values[this.#at++] as number;
    if (tag === OBJECT) {
      const record: Record<string, unknown> = {};
      for (let index = 0; index < count; index++) {
        const key = values[this.#at++] as string;
        setProperty(record, key, this.#value());
      }
      return record;
    }
    if (tag === ARRAY) {
      const array = new Array<unknown>(count);
      for (let index = 0; index < count; index++) {
        array[index] = this.#value();
      }
      return array;
    }
    const map = new Map<unknown, unknown>();
    for (let index = 0; index < count; index++) {
      const key = this.#value();
      map.set(key, this.#value());
    }
    return map;
  }
}
