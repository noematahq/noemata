import {
  Type,
  UnionMode,
  type Column,
  type DataType,
  type Table,
  type TypedArray,
} from '@uwdata/flechette';
import { describeArrowBuffers, packArrowBuffers } from './arrow_buffers.ts';
import { ArrowBodySpans, packedViewOffset } from './arrow_body_spans.ts';
import { ArrowMessageWriter } from './arrow_message_writer.ts';
import type { ArenaReference } from './arena_reader.ts';
import { arrowTransportSchemas } from './arrow_transport_schema.ts';
import {
  ownArrowBytes,
  packArrowColumnStorage,
  type ArrowStorageBatch,
} from './arrow_transport_storage.ts';
import type { ArrowArenaPacket, ArrowTablePacket } from './arrow_transport_types.ts';
import { ArrowTransportError } from './arrow_transport_error.ts';

/** Whether every column has the same batch boundaries, which record batches require. */
export function alignedArrowBatches(table: Table): boolean {
  const batches = table.children[0]?.data ?? [];
  return table.children.every(
    (column) =>
      column.data.length === batches.length &&
      column.data.every((batch, index) => batch.length === batches[index]!.length),
  );
}

/** A buffer region in the body that the metadata addresses. */
interface Region {
  offset: number;
  length: number;
}

/**
 * One record-batch or dictionary-batch message of a table: its field nodes,
 * the buffer views its regions address in order, and the location of the
 * column that holds each view. An absent or empty view has an empty region.
 */
interface ArrowMessage<Location> {
  readonly dictionary: { readonly id: number; readonly isDelta: boolean } | null;
  readonly nodes: number[];
  readonly views: (TypedArray | undefined)[];
  readonly locations: Location[];
  readonly variadic: number[];
}

/** Reused for every table; the encoders copy its bytes before returning. */
const writer = new ArrowMessageWriter();

/**
 * The record-batch and dictionary-batch messages of `table`, in the order
 * they are written: each dictionary batch before the first record batch that
 * reads it. `locate(column)` returns the location of a top-level or dictionary
 * column's storage, and `view` receives each non-empty buffer view.
 */
function arrowMessages<Location>(
  table: Table,
  schema: Table['schema'],
  locate: (column: Column<unknown>) => Location,
  view: (view: TypedArray) => void,
): ArrowMessage<Location>[] {
  const messages: ArrowMessage<Location>[] = [];
  const batches = table.children[0]?.data ?? [];
  const dictionaries = new Map<number, Column<unknown>>();
  function record(
    dictionary: ArrowMessage<Location>['dictionary'],
    types: readonly DataType[],
    batches: readonly ArrowStorageBatch[],
    locations: readonly Location[],
  ): ArrowMessage<Location> {
    const message: ArrowMessage<Location> = {
      dictionary,
      nodes: [],
      views: [],
      locations: [],
      variadic: [],
    };
    function visit(type: DataType, batch: ArrowStorageBatch, location: Location): void {
      message.nodes.push(batch.length, batch.nullCount);
      const add = (data: TypedArray | undefined) => {
        message.views.push(data);
        message.locations.push(location);
        if (data !== undefined && data.byteLength > 0) {
          view(data);
        }
      };
      switch (type.typeId) {
        case Type.Null:
          break;
        case Type.Bool:
        case Type.Int:
        case Type.Time:
        case Type.Duration:
        case Type.Float:
        case Type.Decimal:
        case Type.Date:
        case Type.Timestamp:
        case Type.Interval:
        case Type.FixedSizeBinary:
          add(batch.validity);
          add(batch.values);
          break;
        case Type.Utf8:
        case Type.LargeUtf8:
        case Type.Binary:
        case Type.LargeBinary:
          add(batch.validity);
          add(batch.offsets);
          add(batch.values);
          break;
        case Type.List:
        case Type.LargeList:
        case Type.Map:
          add(batch.validity);
          add(batch.offsets);
          break;
        case Type.ListView:
        case Type.LargeListView:
          add(batch.validity);
          add(batch.offsets);
          add(batch.sizes);
          break;
        case Type.FixedSizeList:
        case Type.Struct:
          add(batch.validity);
          break;
        case Type.RunEndEncoded:
          break;
        case Type.Union:
          add(batch.typeIds);
          if (type.mode !== UnionMode.Sparse) {
            add(batch.offsets);
          }
          break;
        case Type.BinaryView:
        case Type.Utf8View:
          add(batch.validity);
          add(batch.values);
          message.variadic.push(batch.data!.length);
          batch.data!.forEach(add);
          break;
        case Type.Dictionary:
          dictionaryMessages(type, batch.dictionary!);
          add(batch.validity);
          add(batch.values);
          break;
        default:
          throw new ArrowTransportError(`Unsupported Arrow type ${type.typeId}`);
      }
      if ('children' in type) {
        type.children.forEach((field, index) =>
          visit(field.type, batch.children[index]!, location),
        );
      }
    }
    types.forEach((type, index) => visit(type, batches[index]!, locations[index]!));
    return message;
  }
  function dictionaryMessages(
    type: DataType & { typeId: typeof Type.Dictionary },
    column: Column<unknown>,
  ): void {
    if (dictionaries.get(type.id) === column) {
      return;
    }
    dictionaries.set(type.id, column);
    const location = locate(column);
    for (let index = 0; index < column.data.length; index++) {
      messages.push(
        record(
          { id: type.id, isDelta: index > 0 },
          [type.dictionary],
          [column.data[index]!],
          [location],
        ),
      );
    }
  }
  const types = schema.fields.map((field) => field.type);
  const locations = table.children.map(locate);
  for (let index = 0; index < batches.length; index++) {
    messages.push(
      record(
        null,
        types,
        table.children.map((column) => column.data[index]!),
        locations,
      ),
    );
  }
  return messages;
}

/**
 * Writes `messages` with `writer` and returns the written bytes, valid until
 * the next write. `region` places a non-empty view in the body, and
 * `bodyLength` is the body length that every message records.
 */
function writeArrowMessages<Location>(
  messages: readonly ArrowMessage<Location>[],
  region: (view: TypedArray, location: Location) => Region,
  bodyLength: number,
): Uint8Array {
  writer.reset();
  for (const { dictionary, nodes, views, locations, variadic } of messages) {
    const regions = new Array<number>(views.length * 2);
    for (let index = 0; index < views.length; index++) {
      const view = views[index];
      if (view === undefined || view.byteLength === 0) {
        regions[index * 2] = 0;
        regions[index * 2 + 1] = 0;
      } else {
        const placed = region(view, locations[index]!);
        regions[index * 2] = placed.offset;
        regions[index * 2 + 1] = placed.length;
      }
    }
    const layout = { nodes, regions, variadic };
    if (dictionary === null) {
      writer.recordBatch(layout, bodyLength);
    } else {
      writer.dictionaryBatch(dictionary.id, dictionary.isDelta, layout, bodyLength);
    }
  }
  return writer.bytes();
}

/**
 * Write Arrow metadata directly from columns; payload bytes stay in separate
 * buffer handles. With `packShared`, views of shared buffers are copied as
 * well, so the packet references no buffer of `table`.
 */
export function encodeArrowTable(
  table: Table,
  shared: boolean,
  packShared = false,
): ArrowTablePacket {
  if (!alignedArrowBatches(table)) {
    return {
      descriptors:
        shared && !packShared ? describeArrowBuffers(table) : packArrowBuffers(table, packShared),
    };
  }
  const { schema, handle } = arrowTransportSchemas.publish(table.schema);
  const storageForColumn = packArrowColumnStorage(table, shared, packShared);
  const messages = arrowMessages(table, schema, storageForColumn, () => {});
  const buffers: ArrayBufferLike[] = [];
  const offsets = new Map<ArrayBufferLike, number>();
  let byteLength = 0;
  const place = (view: TypedArray, storage: ReturnType<typeof storageForColumn>): Region => {
    const packed = storage.get(view.buffer);
    const buffer = packed?.buffer ?? view.buffer;
    const offset = packed === undefined ? view.byteOffset : packedViewOffset(packed.spans, view);
    let base = offsets.get(buffer);
    if (base === undefined) {
      base = byteLength;
      offsets.set(buffer, base);
      buffers.push(buffer);
      byteLength += Math.ceil(buffer.byteLength / 8) * 8;
    }
    return { offset: base + offset, length: view.byteLength };
  };
  // Places every view before writing, so each message records the whole body length.
  for (const message of messages) {
    message.views.forEach((view, index) => {
      if (view !== undefined && view.byteLength > 0) {
        place(view, message.locations[index]!);
      }
    });
  }
  const metadata = writeArrowMessages(messages, place, byteLength);
  return {
    arrow: {
      schema: handle,
      schema_metadata: table.schema.metadata,
      metadata: ownArrowBytes(metadata, shared),
      buffers,
      num_rows: table.numRows,
    },
  };
}

/** A block that an {@link ArenaAllocator} returned, with a writable view of its bytes. */
export interface ArenaAllocation {
  reference: ArenaReference;
  bytes: Uint8Array;
}

/** Allocates one arena block of `bytes`, or returns `null` when no block is available. */
export type ArenaAllocator = (bytes: number) => ArenaAllocation | null;

/**
 * Copies `table` into one block from `allocate`: the metadata first, then the
 * column bodies from the next 8-byte boundary. The block holds every byte that
 * the metadata addresses, including bytes of shared buffers, so it references
 * no buffer of `table`. Returns `null` when `allocate` does. Throws
 * {@link ArrowTransportError} when the columns' batches are not aligned
 * ({@link alignedArrowBatches}).
 */
export function encodeArrowArenaTable(
  table: Table,
  allocate: ArenaAllocator,
): ArrowArenaPacket | null {
  if (!alignedArrowBatches(table)) {
    throw new ArrowTransportError('Arena packets need aligned column batches');
  }
  const { schema, handle } = arrowTransportSchemas.publish(table.schema);
  const spans = new ArrowBodySpans();
  const messages = arrowMessages(
    table,
    schema,
    () => null,
    (view) => spans.add(view),
  );
  const bodyLength = spans.pack();
  const metadata = writeArrowMessages(
    messages,
    (view) => ({ offset: spans.offset(view), length: view.byteLength }),
    bodyLength,
  );
  const metadataLength = metadata.byteLength;
  const bodyStart = arenaBodyStart(metadataLength);
  const allocation = allocate(bodyStart + bodyLength);
  if (allocation === null) {
    return null;
  }
  allocation.bytes.set(metadata);
  spans.copyTo(allocation.bytes.subarray(bodyStart));
  return {
    arena: {
      schema: handle,
      schema_metadata: table.schema.metadata,
      block: allocation.reference,
      metadata_length: metadataLength,
      num_rows: table.numRows,
    },
  };
}

/** The offset of the column bodies in an arena packet's block. */
export function arenaBodyStart(metadataLength: number): number {
  return Math.ceil(metadataLength / 8) * 8;
}
