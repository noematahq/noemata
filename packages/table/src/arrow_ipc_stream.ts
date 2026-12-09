import {
  Type,
  UnionMode,
  type Column,
  type DataType,
  type Table,
  type TypedArray,
} from '@uwdata/flechette';
import { EOS, MessageHeader } from '@uwdata/flechette/src/constants.js';
import { encodeRecordBatch } from '@uwdata/flechette/src/encode/record-batch.js';
import { encodeDictionaryBatch } from '@uwdata/flechette/src/encode/dictionary-batch.js';
import { writeMessage } from '@uwdata/flechette/src/encode/message.js';
import { MemorySink } from '@uwdata/flechette/src/encode/sink.js';
import type { RecordBatch } from '@uwdata/flechette/src/types.js';
import type { ArrowStorageBatch } from './arrow_transport_storage.ts';
import { ArrowIPCBuilder } from './arrow_ipc_builder.ts';
import { encodeArrowIPCSchema } from './arrow_ipc_schema.ts';
import { ArrowIPCError } from './arrow_ipc_error.ts';

/** Write an uncompressed Arrow stream with cached schema fields and borrowed column buffers. */
export function writeArrowIPCStream(table: Table): Uint8Array<ArrayBuffer> {
  const batches = table.children[0]?.data ?? [];
  for (const column of table.children) {
    if (
      column.data.length !== batches.length ||
      column.data.some((batch, index) => batch.length !== batches[index]!.length)
    ) {
      throw new ArrowIPCError('Columns have inconsistent batch sizes');
    }
  }
  const sink = new MemorySink();
  const builder = new ArrowIPCBuilder(sink);
  const dictionaries = new Map<Column<unknown>, number>();
  const ids = new Map<DataType, number>();
  function visit(batch: ArrowStorageBatch | undefined): void {
    if (batch === undefined) {
      return;
    }
    if (batch.dictionary !== undefined) {
      const column = batch.dictionary;
      let id = dictionaries.get(column);
      if (id === undefined) {
        id = dictionaries.size;
        dictionaries.set(column, id);
      }
      ids.set(column.type, id);
      visit(column.data[0]);
    }
    batch.children?.forEach(visit);
  }
  table.children.forEach((column) => visit(column.data[0]));
  writeMessage(builder, MessageHeader.Schema, encodeArrowIPCSchema(builder, table.schema, ids), 0);
  for (const [column, id] of dictionaries) {
    for (let index = 0; index < column.data.length; index++) {
      const record = new IPCRecord();
      record.visit(column.type, column.data[index]!);
      writeMessage(
        builder,
        MessageHeader.DictionaryBatch,
        encodeDictionaryBatch(builder, { id, isDelta: index > 0, data: record }, null),
        record.byteLength,
      );
      record.write(builder);
    }
  }
  for (let index = 0; index < batches.length; index++) {
    const record = new IPCRecord();
    for (const column of table.children) {
      record.visit(column.type, column.data[index]!);
    }
    writeMessage(
      builder,
      MessageHeader.RecordBatch,
      encodeRecordBatch(builder, record, null),
      record.byteLength,
    );
    record.write(builder);
  }
  builder.addBuffer(EOS);
  return sink.finish() as Uint8Array<ArrayBuffer>;
}

/** Field nodes and buffer regions for one record, including nested fields. */
class IPCRecord implements RecordBatch {
  byteLength = 0;
  readonly nodes: RecordBatch['nodes'] = [];
  readonly regions: RecordBatch['regions'] = [];
  readonly variadic: number[] = [];
  readonly buffers: Uint8Array[] = [];

  #buffer(value: TypedArray | undefined): void {
    if (value === undefined) {
      throw new ArrowIPCError('Missing Arrow batch buffer');
    }
    const length = value.byteLength;
    this.regions.push({ offset: this.byteLength, length });
    this.buffers.push(new Uint8Array(value.buffer, value.byteOffset, length));
    this.byteLength += Math.ceil(length / 8) * 8;
  }

  visit(type: DataType, batch: ArrowStorageBatch): void {
    this.nodes.push({ length: batch.length, nullCount: batch.nullCount });
    switch (type.typeId) {
      case Type.Null:
        return;
      case Type.Bool:
      case Type.Int:
      case Type.Time:
      case Type.Duration:
      case Type.Float:
      case Type.Date:
      case Type.Timestamp:
      case Type.Decimal:
      case Type.Interval:
      case Type.FixedSizeBinary:
      case Type.Dictionary:
        this.#buffer(batch.validity);
        this.#buffer(batch.values);
        return;
      case Type.Utf8:
      case Type.LargeUtf8:
      case Type.Binary:
      case Type.LargeBinary:
        this.#buffer(batch.validity);
        this.#buffer(batch.offsets);
        this.#buffer(batch.values);
        return;
      case Type.BinaryView:
      case Type.Utf8View:
        this.#buffer(batch.validity);
        this.#buffer(batch.values);
        this.variadic.push(batch.data!.length);
        for (const buffer of batch.data!) {
          this.#buffer(buffer);
        }
        return;
      case Type.List:
      case Type.LargeList:
      case Type.Map:
        this.#buffer(batch.validity);
        this.#buffer(batch.offsets);
        break;
      case Type.ListView:
      case Type.LargeListView:
        this.#buffer(batch.validity);
        this.#buffer(batch.offsets);
        this.#buffer(batch.sizes);
        break;
      case Type.FixedSizeList:
      case Type.Struct:
        this.#buffer(batch.validity);
        break;
      case Type.RunEndEncoded:
        break;
      case Type.Union:
        this.#buffer(batch.typeIds);
        if (type.mode === UnionMode.Dense) {
          this.#buffer(batch.offsets);
        }
        break;
      default:
        throw new ArrowIPCError(`Unsupported Arrow IPC type ${type.typeId}`);
    }
    if ('children' in type) {
      for (let index = 0; index < type.children.length; index++) {
        this.visit(type.children[index]!.type, batch.children![index]!);
      }
    }
  }

  write(builder: ArrowIPCBuilder): void {
    for (const buffer of this.buffers) {
      builder.addBuffer(buffer);
    }
  }
}
