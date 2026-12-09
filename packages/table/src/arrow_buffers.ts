import { batchType, Column, Table, Type } from '@uwdata/flechette';
import type { Batch, Schema, TypedArray, OffsetArray } from '@uwdata/flechette';
import { ARROW_READ_OPTIONS } from './arrow_read_options.ts';
import { ArrowBodySpans, packedViewOffset, type PackedBuffer } from './arrow_body_spans.ts';
import { canShareArrowBuffers, visitArrowColumnViews } from './arrow_transport_storage.ts';
import {
  describeArrowSchema,
  describeArrowType,
  restoreArrowSchema,
  restoreArrowType,
  type ArrowSchemaDescriptor,
  type ArrowTypeDescriptor,
} from './arrow_schema_descriptor.ts';

/** Immutable column storage. Shared buffers are read-only by contract. */
export interface ArrowBufferTable {
  schema: ArrowSchemaDescriptor;
  num_rows: number;
  columns: ArrowBufferColumn[];
}

interface ArrowBufferColumn {
  type: ArrowTypeDescriptor;
  batches: ArrowBufferBatch[];
}

/** Optional buffers follow the physical layout of the batch's Arrow type. */
interface ArrowBufferBatch {
  type: ArrowTypeDescriptor;
  length: number;
  null_count: number;
  validity?: ArrowBufferView;
  values?: ArrowBufferView;
  offsets?: ArrowBufferView;
  sizes?: ArrowBufferView;
  children?: ArrowBufferBatch[];
  dictionary?: ArrowBufferColumn;
  type_ids?: ArrowBufferView;
  data?: ArrowBufferView[];
}

const arrayConstructors = {
  Int8Array,
  Uint8Array,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  BigInt64Array,
  BigUint64Array,
  Float32Array,
  Float64Array,
};

/** A typed view is constructed only by the thread that reads the column. */
interface ArrowBufferView {
  type: keyof typeof arrayConstructors;
  buffer: ArrayBufferLike;
  byte_offset: number;
  length: number;
}

const tables = new WeakMap<Table, ArrowBufferTable>();
const sharedColumns = new WeakMap<Column<unknown>, ArrowBufferColumn>();
type PackedBuffers = Map<ArrayBufferLike, PackedBuffer>;

/**
 * Publish immutable column buffers once, without Arrow IPC encoding. Browsers
 * without shared-memory access retain ordinary buffers for structured cloning.
 */
export function describeArrowBuffers(table: Table): ArrowBufferTable {
  let result = tables.get(table);
  if (result === undefined) {
    const buffers: PackedBuffers = canShareArrowBuffers()
      ? packBuffers(table, SharedArrayBuffer, sharedColumns, false)
      : new Map();
    result = describeTable(table, (view) => describeView(view, buffers), sharedColumns);
    tables.set(table, result);
  }
  return result;
}

/** Pack used spans of unpublished columns; pooled-buffer slices may be filled later. */
function packBuffers(
  table: Table,
  BufferType: new (size: number) => ArrayBufferLike,
  publishedColumns: WeakMap<Column<unknown>, ArrowBufferColumn> | null,
  packShared: boolean,
): PackedBuffers {
  const spans = new ArrowBodySpans();
  visitArrowColumnViews(
    table,
    (view) => {
      if (packShared || view.buffer instanceof ArrayBuffer) {
        spans.add(view);
      }
    },
    (column) => publishedColumns?.has(column) !== true,
  );
  return spans.packInto((bytes) => new BufferType(bytes));
}

/**
 * Pack used spans into one owned allocation, preserving source storage. Views
 * of shared buffers stay in place unless `packShared` is set.
 */
export function packArrowBuffers(table: Table, packShared = false): ArrowBufferTable {
  const buffers = packBuffers(table, ArrayBuffer, null, packShared);
  return describeTable(table, (view) => describeView(view, buffers), new Map());
}

/** Transfer only a packet from {@link packArrowBuffers}; shared input views remain shared. */
export function transferableArrowBuffers(table: ArrowBufferTable): ArrayBuffer[] {
  return [...backingBuffers(table)].filter((buffer) => buffer instanceof ArrayBuffer);
}

function describeTable(
  table: Table,
  view: (value: TypedArray | undefined) => ArrowBufferView | undefined,
  columns: Map<Column<unknown>, ArrowBufferColumn> | WeakMap<Column<unknown>, ArrowBufferColumn>,
): ArrowBufferTable {
  function describeColumn(column: Column<unknown>): ArrowBufferColumn {
    let result = columns.get(column);
    if (result === undefined) {
      result = { type: describeArrowType(column.type), batches: column.data.map(describeBatch) };
      columns.set(column, result);
    }
    return result;
  }

  function describeBatch(batch: Batch<unknown>): ArrowBufferBatch {
    const result: ArrowBufferBatch = {
      type: describeArrowType(batch.type),
      length: batch.length,
      null_count: batch.nullCount,
      validity: view(batch.validity),
      values: view(batch.values),
      offsets: view(batch.offsets),
      sizes: view(batch.sizes),
      children: batch.children?.map(describeBatch),
    };
    if (batch.type.typeId === Type.Dictionary) {
      // Flechette declares these members on subclasses, outside its exported Batch type.
      const dictionary = (batch as Batch<unknown> & { dictionary: Column<unknown> }).dictionary;
      result.dictionary = describeColumn(dictionary);
    } else if (batch.type.typeId === Type.Union) {
      result.type_ids = view((batch as Batch<unknown> & { typeIds: Int8Array }).typeIds);
    } else if (batch.type.typeId === Type.BinaryView || batch.type.typeId === Type.Utf8View) {
      result.data = (batch as Batch<unknown> & { data: Uint8Array[] }).data.map((data) =>
        view(data)!,
      );
    }
    return result;
  }

  return {
    schema: describeArrowSchema(table.schema),
    num_rows: table.numRows,
    columns: table.children.map(describeColumn),
  };
}

function describeView(
  view: TypedArray | undefined,
  buffers: PackedBuffers,
): ArrowBufferView | undefined {
  if (view === undefined) {
    return undefined;
  }
  const packed = buffers.get(view.buffer);
  return {
    // Node Buffers are Uint8Array views, with a different constructor name.
    type:
      view instanceof Uint8Array
        ? 'Uint8Array'
        : (view.constructor.name as keyof typeof arrayConstructors),
    buffer: packed?.buffer ?? view.buffer,
    byte_offset: packed === undefined ? view.byteOffset : packedViewOffset(packed.spans, view),
    length: view.length,
  };
}

function restoreView(view: ArrowBufferView | undefined): TypedArray | undefined {
  if (view === undefined) {
    return undefined;
  }
  const Constructor: new (
    buffer: ArrayBufferLike,
    byteOffset: number,
    length: number,
  ) => TypedArray = arrayConstructors[view.type];
  return new Constructor(view.buffer, view.byte_offset, view.length);
}

/** Construct local readers over the published buffers without parsing IPC. */
export function restoreArrowBuffers(
  descriptor: ArrowBufferTable,
  schema: Schema = restoreArrowSchema(descriptor.schema),
): Table {
  const restored = new Map<ArrowBufferColumn, Column<unknown>>();
  function column(value: ArrowBufferColumn): Column<unknown> {
    let result = restored.get(value);
    if (result === undefined) {
      result = new Column(value.batches.map(batch), restoreArrowType(value.type));
      restored.set(value, result);
    }
    return result;
  }
  function batch(value: ArrowBufferBatch): Batch<unknown> {
    const type = restoreArrowType(value.type);
    const Constructor: new (
      options: ConstructorParameters<typeof Batch>[0] & {
        typeIds?: Int8Array;
        data?: Uint8Array[];
      },
    ) => Batch<unknown> = batchType(type, ARROW_READ_OPTIONS);
    const result = new Constructor({
      type,
      length: value.length,
      nullCount: value.null_count,
      validity: restoreView(value.validity) as Uint8Array | undefined,
      values: restoreView(value.values),
      offsets: restoreView(value.offsets) as OffsetArray | undefined,
      sizes: restoreView(value.sizes) as OffsetArray | undefined,
      children: value.children?.map(batch),
      typeIds: restoreView(value.type_ids) as Int8Array | undefined,
      data: value.data?.map((view) => restoreView(view) as Uint8Array),
    });
    if (value.dictionary !== undefined) {
      (result as Batch<unknown> & { setDictionary(value: Column<unknown>): void }).setDictionary(
        column(value.dictionary),
      );
    }
    return result;
  }
  return new Table(schema, descriptor.columns.map(column));
}

/** Count each backing allocation once, including bytes outside a sliced view. */
export function arrowBufferByteLength(table: ArrowBufferTable | Table): number {
  return [...backingBuffers(table)].reduce((total, buffer) => total + buffer.byteLength, 0);
}

function backingBuffers(table: ArrowBufferTable | Table): Set<ArrayBufferLike> {
  const buffers = new Set<ArrayBufferLike>();
  visitBufferViews(table, null, (view) => buffers.add(view.buffer));
  return buffers;
}

function visitBufferViews(
  table: ArrowBufferTable | Table,
  published: WeakMap<Column<unknown>, ArrowBufferColumn> | null,
  visit: (view: TypedArray | ArrowBufferView) => void,
): void {
  const visited = new Set<ArrowBufferColumn | Column<unknown>>();
  function column(value: ArrowBufferColumn | Column<unknown>): void {
    if (visited.has(value) || (value instanceof Column && published?.has(value))) {
      return;
    }
    visited.add(value);
    ('batches' in value ? value.batches : value.data).forEach(batch);
  }
  function batch(value: {
    validity?: Uint8Array | ArrowBufferView;
    values?: TypedArray | ArrowBufferView;
    offsets?: OffsetArray | ArrowBufferView;
    sizes?: OffsetArray | ArrowBufferView;
    children?: Batch<unknown>[] | ArrowBufferBatch[];
    dictionary?: Column<unknown> | ArrowBufferColumn;
    typeIds?: Int8Array;
    type_ids?: ArrowBufferView;
    data?: (Uint8Array | ArrowBufferView)[];
  }): void {
    for (const view of [
      value.validity,
      value.values,
      value.offsets,
      value.sizes,
      value.type_ids,
      value.typeIds,
      ...(value.data ?? []),
    ]) {
      if (view !== undefined) {
        visit(view);
      }
    }
    value.children?.forEach(batch);
    if (value.dictionary !== undefined) {
      column(value.dictionary);
    }
  }
  ('columns' in table ? table.columns : table.children).forEach(column);
}
