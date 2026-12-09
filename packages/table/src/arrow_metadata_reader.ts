import {
  Column,
  Table,
  Type,
  UnionMode,
  batchType,
  type Batch,
  type DataType,
  type OffsetArray,
  type Schema,
  type TypedArray,
} from '@uwdata/flechette';
import { MessageHeader } from '@uwdata/flechette/src/constants.js';
import {
  readObject,
  readOffset,
  readInt32,
  readUint32,
  readUint8,
  readBoolean,
} from '@uwdata/flechette/src/util/read.js';
import { ARROW_READ_OPTIONS } from './arrow_read_options.ts';
import { ArrowTransportError } from './arrow_transport_error.ts';
import type { ArrowMetadataTable } from './arrow_transport_types.ts';

interface ViewConstructor<T extends TypedArray> {
  new (length: number): T;
  new (buffer: ArrayBufferLike, offset: number, length: number): T;
  readonly BYTES_PER_ELEMENT: number;
}

type BatchOptions = ConstructorParameters<typeof Batch>[0] & {
  typeIds?: Int8Array;
  data?: Uint8Array[];
};
const emptyViews = new Map<ViewConstructor<TypedArray>, TypedArray>();
const emptyColumns = new WeakMap<DataType, Column<unknown>>();

function emptyView<T extends TypedArray>(Constructor: ViewConstructor<T>): T {
  let value = emptyViews.get(Constructor);
  if (value === undefined) {
    value = new Constructor(0);
    emptyViews.set(Constructor, value);
  }
  return value as T;
}

function makeColumn(batches: Batch<unknown>[], type: DataType): Column<unknown> {
  if (batches.length > 0) {
    return new Column(batches, type);
  }
  let column = emptyColumns.get(type);
  if (column === undefined) {
    column = new Column([], type);
    emptyColumns.set(type, column);
  }
  return column;
}

function uint64(bytes: Uint8Array, offset: number): number {
  const value = readUint32(bytes, offset) + readUint32(bytes, offset + 4) * 4294967296;
  if (offset < 0 || offset + 8 > bytes.length || !Number.isSafeInteger(value)) {
    throw new ArrowTransportError('Invalid Arrow metadata integer');
  }
  return value;
}

function vector(bytes: Uint8Array, offset: number | null): number {
  return offset === null ? 0 : offset + readInt32(bytes, offset) + 4;
}

/** Cursor over one record's field nodes and buffer regions. */
class BatchCursor {
  readonly #head: Uint8Array;
  readonly #bodies: readonly Uint8Array[];
  readonly #bases: readonly number[];
  #nodes: number;
  #regions: number;
  #variadic: number;

  constructor(
    head: Uint8Array,
    offset: number,
    bodies: readonly Uint8Array[],
    bases: readonly number[],
  ) {
    const get = readObject(head, offset);
    this.#head = head;
    this.#bodies = bodies;
    this.#bases = bases;
    this.#nodes = vector(head, get(6, readOffset));
    this.#regions = vector(head, get(8, readOffset));
    this.#variadic = vector(head, get(12, readOffset));
  }

  node(type: DataType): BatchOptions {
    const length = uint64(this.#head, this.#nodes);
    const nullCount = uint64(this.#head, this.#nodes + 8);
    this.#nodes += 16;
    if (nullCount > length) {
      throw new ArrowTransportError('Arrow null count exceeds batch length');
    }
    return { type, length, nullCount };
  }

  view<T extends TypedArray>(Constructor: ViewConstructor<T>): T {
    const offset = uint64(this.#head, this.#regions);
    const length = uint64(this.#head, this.#regions + 8);
    this.#regions += 16;
    if (length === 0) {
      return emptyView(Constructor);
    }
    let index = this.#bases.length - 1;
    while (index >= 0 && this.#bases[index]! > offset) {
      index--;
    }
    const body = this.#bodies[index];
    const start = offset - this.#bases[index]!;
    if (
      body === undefined ||
      start + length > body.byteLength ||
      (body.byteOffset + start) % Constructor.BYTES_PER_ELEMENT !== 0 ||
      length % Constructor.BYTES_PER_ELEMENT !== 0
    ) {
      throw new ArrowTransportError(
        'Arrow buffer region is outside or misaligned within its handle',
      );
    }
    return new Constructor(
      body.buffer,
      body.byteOffset + start,
      length / Constructor.BYTES_PER_ELEMENT,
    );
  }

  variadic(): number {
    const count = uint64(this.#head, this.#variadic);
    this.#variadic += 8;
    return count;
  }
}

/** Construct local readers over separate shared or owned buffers. */
export function readArrowMetadata(packet: ArrowMetadataTable, schema: Schema): Table {
  return readArrowMessages(
    new Uint8Array(packet.metadata),
    packet.buffers.map((buffer) => new Uint8Array(buffer)),
    packet.num_rows,
    schema,
  );
}

/**
 * Construct readers whose views cover `bodies`, which the metadata in `bytes`
 * addresses as one concatenation with each body padded to 8 bytes.
 */
export function readArrowMessages(
  bytes: Uint8Array,
  bodies: readonly Uint8Array[],
  numRows: number,
  schema: Schema,
): Table {
  const bases: number[] = [];
  let total = 0;
  for (const body of bodies) {
    bases.push(total);
    total += Math.ceil(body.byteLength / 8) * 8;
  }
  const dictionaries = new Map<number, Column<unknown>>();
  const dictionaryTypes = new Map<number, DataType>();
  function scan(type: DataType): void {
    if (type.typeId === Type.Dictionary) {
      dictionaryTypes.set(type.id, type.dictionary);
      scan(type.dictionary);
    } else if ('children' in type) {
      type.children.forEach((field) => scan(field.type));
    }
  }
  schema.fields.forEach((field) => scan(field.type));
  const batches = schema.fields.map((): Batch<unknown>[] => []);
  function children(
    type: DataType & { children: Schema['fields'] },
    cursor: BatchCursor,
  ): Batch<unknown>[] {
    const result = new Array<Batch<unknown>>(type.children.length);
    for (let index = 0; index < result.length; index++) {
      result[index] = batch(type.children[index]!.type, cursor);
    }
    return result;
  }
  function batch(type: DataType, cursor: BatchCursor): Batch<unknown> {
    const value = cursor.node(type);
    const Constructor: new (options: BatchOptions) => Batch<unknown> = batchType(
      type,
      ARROW_READ_OPTIONS,
    );
    switch (type.typeId) {
      case Type.Null:
        value.nullCount = value.length;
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
        value.validity = cursor.view(Uint8Array);
        value.values = cursor.view<TypedArray>(
          ('values' in type ? type.values : undefined) ?? Uint8Array,
        );
        break;
      case Type.Utf8:
      case Type.LargeUtf8:
      case Type.Binary:
      case Type.LargeBinary:
        value.validity = cursor.view(Uint8Array);
        value.offsets = cursor.view<OffsetArray>(type.offsets);
        value.values = cursor.view(Uint8Array);
        break;
      case Type.List:
      case Type.LargeList:
      case Type.Map:
        value.validity = cursor.view(Uint8Array);
        value.offsets = cursor.view<OffsetArray>(type.offsets);
        value.children = children(type, cursor);
        break;
      case Type.ListView:
      case Type.LargeListView:
        value.validity = cursor.view(Uint8Array);
        value.offsets = cursor.view<OffsetArray>(type.offsets);
        value.sizes = cursor.view<OffsetArray>(type.offsets);
        value.children = children(type, cursor);
        break;
      case Type.FixedSizeList:
      case Type.Struct:
        value.validity = cursor.view(Uint8Array);
        value.children = children(type, cursor);
        break;
      case Type.RunEndEncoded:
        value.children = children(type, cursor);
        break;
      case Type.Union:
        value.typeIds = cursor.view(Int8Array);
        if (type.mode !== UnionMode.Sparse) {
          value.offsets = cursor.view(type.offsets);
        }
        value.children = children(type, cursor);
        break;
      case Type.BinaryView:
      case Type.Utf8View:
        value.validity = cursor.view(Uint8Array);
        value.values = cursor.view(Uint8Array);
        value.data = new Array<Uint8Array>(cursor.variadic());
        for (let index = 0; index < value.data.length; index++) {
          value.data[index] = cursor.view(Uint8Array);
        }
        break;
      case Type.Dictionary: {
        value.validity = cursor.view(Uint8Array);
        value.values = cursor.view<TypedArray>(type.indices.values);
        const dictionary = dictionaries.get(type.id);
        if (dictionary === undefined) {
          throw new ArrowTransportError(`Missing Arrow dictionary ${type.id}`);
        }
        const result = new Constructor(value) as Batch<unknown> & {
          setDictionary(column: Column<unknown>): Batch<unknown>;
        };
        return result.setDictionary(dictionary);
      }
      default:
        throw new ArrowTransportError(`Unsupported Arrow type ${type.typeId}`);
    }
    return new Constructor(value);
  }
  for (let position = 0; position < bytes.length;) {
    if (position + 8 > bytes.length || readInt32(bytes, position) !== -1) {
      throw new ArrowTransportError('Invalid Arrow metadata continuation');
    }
    const length = readInt32(bytes, position + 4);
    if (length <= 0 || position + 8 + length > bytes.length) {
      throw new ArrowTransportError('Invalid Arrow metadata message length');
    }
    const head = bytes.subarray(position + 8, position + 8 + length);
    position += 8 + length;
    const get = readObject(head, 0);
    const kind = get(6, readUint8);
    const offset = get(8, readOffset);
    if (kind === MessageHeader.RecordBatch) {
      const cursor = new BatchCursor(head, offset, bodies, bases);
      schema.fields.forEach((field, index) => batches[index]!.push(batch(field.type, cursor)));
    } else if (kind === MessageHeader.DictionaryBatch) {
      const dict = readObject(head, offset);
      const id = dict(4, uint64, 0);
      const type = dictionaryTypes.get(id);
      if (type === undefined) {
        throw new ArrowTransportError(`Unknown Arrow dictionary ${id}`);
      }
      const value = batch(type, new BatchCursor(head, dict(6, readOffset), bodies, bases));
      const old = dict(8, readBoolean, false) ? dictionaries.get(id) : null;
      dictionaries.set(id, new Column(old ? [...old.data, value] : [value], type));
    } else {
      throw new ArrowTransportError(`Unexpected Arrow metadata message ${kind}`);
    }
  }
  const table = new Table(
    schema,
    batches.map((values, index) => makeColumn(values, schema.fields[index]!.type)),
  );
  if (table.numRows !== numRows) {
    throw new ArrowTransportError('Arrow packet row count differs from its batches');
  }
  return table;
}
