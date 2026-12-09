import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  batchType,
  Column,
  Table as ArrowTable,
  columnFromArray,
  dictionary,
  field,
  int32,
  int8,
  uint64,
  float64,
  utf8,
  struct,
  list,
  map,
  bool,
  decimal,
  timestamp,
  union,
  runEndEncoded,
  utf8View,
  tableFromArrays,
  tableFromColumns,
} from '@uwdata/flechette';
import type { Batch, DataType, Schema } from '@uwdata/flechette';
import {
  describeArrowBuffers,
  restoreArrowBuffers,
  arrowBufferByteLength,
  packArrowBuffers,
  transferableArrowBuffers,
} from './arrow_buffers.ts';
import { restoreArrowSchema } from './arrow_schema_descriptor.ts';
import { Table } from './table.ts';
import { DeferredArrow } from './deferred_arrow.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('preserves declared row ordering when restoring worker buffers', () => {
  const source = Table.fromArrays({ time: [20, 10], value: [1, 2] }).withOrdering([
    { column: 'time', direction: 'desc', nulls: 'last' },
    { column: 'value', direction: 'asc' },
  ]);
  const received = Table.fromArrowBuffers(
    structuredClone(source.toArrowBuffers()),
    structuredClone(source.meta),
    structuredClone(source.columnMeta),
  );
  expect({ rows: received.toRecords(), ordering: received.ordering, meta: received.meta }).toEqual({
    rows: source.toRecords(),
    ordering: source.ordering,
    meta: source.meta,
  });
});

function roundTrip(table: ArrowTable): ArrowTable {
  return restoreArrowBuffers(structuredClone(describeArrowBuffers(table)));
}

function rawColumn(
  type: DataType,
  storage: Omit<ConstructorParameters<typeof Batch>[0], 'type'> & {
    typeIds?: Int8Array;
    data?: Uint8Array[];
  },
): Column<unknown> {
  const Constructor: new (options: ConstructorParameters<typeof Batch>[0]) => Batch<unknown> =
    batchType(type, { useBigInt: true });
  return new Column([new Constructor({ ...storage, type })], type);
}

it('compacts sliced buffers while preserving aliases and attached input storage', () => {
  const buffer = new ArrayBuffer(64);
  const values = new Int32Array(buffer, 8, 3);
  values.set([10, 20, 30]);
  const original = rawColumn(int32(), {
    values,
    validity: new Uint8Array(buffer, 0, 0),
    length: 3,
    nullCount: 0,
  });
  const input = tableFromColumns({ a: original, b: original });
  const wire = describeArrowBuffers(input);
  const received = roundTrip(input);
  expect({
    records: received.toArray(),
    original: Array.from(values),
    shared: wire.columns[0]!.batches[0]!.values!.buffer instanceof SharedArrayBuffer,
    sameColumn: wire.columns[0] === wire.columns[1],
    offset: wire.columns[0]!.batches[0]!.values!.byte_offset,
    bytes: [arrowBufferByteLength(input), arrowBufferByteLength(wire)],
  }).toEqual({
    records: [
      { a: 10, b: 10 },
      { a: 20, b: 20 },
      { a: 30, b: 30 },
    ],
    original: [10, 20, 30],
    shared: true,
    sameColumn: true,
    offset: 0,
    bytes: [64, 12],
  });
});

it('packs independent buffers together with alignment for 64-bit views', () => {
  const input = tableFromColumns({
    narrow: rawColumn(int8(), { values: new Int8Array([7]), length: 1, nullCount: 0 }),
    wide: rawColumn(uint64(), {
      values: new BigUint64Array([9007199254740993n]),
      length: 1,
      nullCount: 0,
    }),
  });
  const wire = describeArrowBuffers(input);
  const [narrow, wide] = wire.columns.map((column) => column.batches[0]!.values!);
  expect({
    sharedBacking: narrow!.buffer === wide!.buffer,
    offsets: [narrow!.byte_offset, wide!.byte_offset],
    bytes: arrowBufferByteLength(wire),
    records: restoreArrowBuffers(structuredClone(wire)).toArray(),
  }).toEqual({
    sharedBacking: true,
    offsets: [0, 8],
    bytes: 16,
    records: [{ narrow: 7, wide: 9007199254740993n }],
  });
});

it('owns empty output views without retaining or detaching their source allocation', () => {
  const buffer = new ArrayBuffer(64);
  const input = tableFromColumns({
    value: rawColumn(int32(), {
      values: new Int32Array(buffer, 32, 0),
      length: 0,
      nullCount: 0,
    }),
  });
  const packet = packArrowBuffers(input);
  const received = structuredClone(packet, { transfer: transferableArrowBuffers(packet) });
  expect({
    sourceBytes: buffer.byteLength,
    packetBytes: arrowBufferByteLength(received),
    records: restoreArrowBuffers(received).toArray(),
  }).toEqual({ sourceBytes: 64, packetBytes: 0, records: [] });
});

it('copies a later table from another slice of a pooled backing buffer', () => {
  const backing = new ArrayBuffer(16);
  const first = new Int32Array(backing, 0, 2);
  first.set([1, 2]);
  const firstTable = tableFromColumns({ value: columnFromArray(first) });
  const published = describeArrowBuffers(firstTable);
  const later = new Int32Array(backing, 8, 2);
  later.set([3, 4]);
  const laterTable = tableFromColumns({ value: columnFromArray(later) });
  expect({
    first: restoreArrowBuffers(published).toArray(),
    later: roundTrip(laterTable).toArray(),
    reusedTable: describeArrowBuffers(firstTable) === published,
  }).toEqual({
    first: [{ value: 1 }, { value: 2 }],
    later: [{ value: 3 }, { value: 4 }],
    reusedTable: true,
  });
});

it('reuses published columns when a new table selects them', () => {
  const input = tableFromArrays({ selected: [1, 2], omitted: [3, 4] });
  const original = describeArrowBuffers(input);
  const selected = describeArrowBuffers(tableFromColumns({ renamed: input.children[0]! }));
  expect(selected.columns[0]).toBe(original.columns[0]);
  expect(restoreArrowBuffers(structuredClone(selected)).toArray()).toEqual([
    { renamed: 1 },
    { renamed: 2 },
  ]);
});

it('preserves nested types, nulls, bigint extraction, metadata and batch layout', () => {
  const types = {
    nested: struct([field('id', uint64()), field('names', list(utf8()))]),
    entries: map(utf8(), int32()),
    label: dictionary(utf8()),
    present: bool(),
    amount: decimal(12, 2),
    at: timestamp(),
  };
  const input = tableFromArrays(
    {
      nested: [{ id: 9007199254740993n, names: ['a', null] }, null, { id: 1n, names: [] }],
      entries: [[['a', 1]], null, [['b', 2]]],
      label: ['same', null, 'same'],
      present: [true, false, null],
      amount: [1.25, null, -2.5],
      at: [1700000000000, null, 1700000000001],
    },
    { types, useBigInt: true, maxBatchRows: 2 },
  );
  input.schema.metadata = new Map([['source', 'test']]);
  input.schema.fields[0]!.metadata = new Map([['nested', 'metadata']]);
  const output = roundTrip(input);
  expect({
    rows: output.toArray(),
    schema: output.schema,
    batches: output.children.map((c) => c.data.map((b) => b.length)),
  }).toEqual({
    rows: input.toArray(),
    schema: input.schema,
    batches: input.children.map((c) => c.data.map((b) => b.length)),
  });
});

it('retains a different dictionary for each batch without rebuilding its values', () => {
  const a = columnFromArray(['first', 'second'], dictionary(utf8()));
  const b = columnFromArray(['third', 'first'], dictionary(utf8()));
  const input = tableFromColumns({ value: new Column([...a.data, ...b.data], a.type) });
  const output = roundTrip(input);
  expect({ rows: output.toArray(), batches: output.children[0]!.data.length }).toEqual({
    rows: [{ value: 'first' }, { value: 'second' }, { value: 'third' }, { value: 'first' }],
    batches: 2,
  });
});

it('plans and forwards received tables without constructing column readers', () => {
  const original = Table.fromArrays({ value: [1, 2] });
  const buffers = structuredClone(original.toArrowBuffers());
  expect(ArrayBuffer.isView(buffers.columns[0]!.batches[0]!.values)).toBe(false);
  const deferred = DeferredArrow.fromBuffers(buffers);
  const read = vi.spyOn(deferred, 'arrow', 'get');
  const received = Table.fromDeferredArrow(deferred, {}, {});
  const annotated = received.withColumnMeta({ value: { label: 'Value' } });
  expect({
    schema: annotated.getSchema(),
    count: annotated.numRows,
    buffers: annotated.toArrowBuffers(),
  }).toEqual({
    schema: original.getSchema(),
    count: 2,
    buffers,
  });
  expect(received.toArrowBuffers()).toBe(buffers);
  expect(read).not.toHaveBeenCalled();
  expect(received.toRecords()).toEqual([{ value: 1 }, { value: 2 }]);
  expect(read).toHaveBeenCalled();
});

describe.each(['constructor missing', 'browser not isolated'])(
  'shared memory unavailable: %s',
  (reason) => {
    it('clones ordinary buffers without detaching the input', () => {
      if (reason === 'constructor missing') {
        vi.stubGlobal('SharedArrayBuffer', undefined);
      } else {
        vi.stubGlobal('crossOriginIsolated', false);
      }
      const input = tableFromArrays({ value: [1, null, 3] });
      const wire = describeArrowBuffers(input);
      expect(wire.columns[0]!.batches[0]!.values!.buffer).toBeInstanceOf(ArrayBuffer);
      expect(roundTrip(input).toArray()).toEqual(input.toArray());
      const packed = packArrowBuffers(input);
      const received = structuredClone(packed, { transfer: transferableArrowBuffers(packed) });
      expect(restoreArrowBuffers(received).toArray()).toEqual(input.toArray());
      expect(input.toArray()).toEqual([{ value: 1 }, { value: null }, { value: 3 }]);
    });
  },
);

it('restores union type IDs, run ends and long UTF-8 views', () => {
  const first = columnFromArray([7], int32()).data[0]!;
  const second = columnFromArray(['text'], utf8()).data[0]!;
  const variants = rawColumn(union(1, [int32(), utf8()], [3, 8]), {
    length: 2,
    nullCount: 0,
    typeIds: new Int8Array([8, 3]),
    offsets: new Int32Array([0, 0]),
    children: [first, second],
  });
  const runs = rawColumn(runEndEncoded(int32(), utf8()), {
    length: 4,
    nullCount: 0,
    children: [
      columnFromArray([2, 4], int32()).data[0]!,
      columnFromArray(['a', 'b'], utf8()).data[0]!,
    ],
  });
  const text = new TextEncoder().encode('a string longer than twelve bytes');
  const values = new Uint8Array(16);
  new DataView(values.buffer).setInt32(0, text.length, true);
  values.set(text.subarray(0, 4), 4);
  const view = rawColumn(utf8View(), { length: 1, nullCount: 0, values, data: [text] });
  expect(
    [variants, runs, view].map((c) => roundTrip(tableFromColumns({ value: c })).toArray()),
  ).toEqual([
    [{ value: 'text' }, { value: 7 }],
    [{ value: 'a' }, { value: 'a' }, { value: 'b' }, { value: 'b' }],
    [{ value: new TextDecoder().decode(text) }],
  ]);
});

it('retains schemas and metadata for empty tables', () => {
  const schema: Schema = {
    fields: [field('value', float64(), false)],
    metadata: new Map([['source', 'empty']]),
  };
  const input = new ArrowTable(schema, [new Column([], float64())]);
  const wire = structuredClone(describeArrowBuffers(input));
  expect({
    schema: restoreArrowSchema(wire.schema),
    rows: restoreArrowBuffers(wire).toArray(),
    bytes: arrowBufferByteLength(wire),
  }).toEqual({ schema, rows: [], bytes: 0 });
});
