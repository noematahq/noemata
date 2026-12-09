import { afterEach, expect, it, vi } from 'vitest';
import {
  batchType,
  Column,
  Table as ArrowTable,
  columnFromArray,
  dictionary,
  field,
  int32,
  int16,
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
  type Batch,
  type DataType,
  Version,
} from '@uwdata/flechette';
import {
  alignedArrowBatches,
  encodeArrowArenaTable,
  encodeArrowTable,
} from './arrow_metadata_writer.ts';
import { SharedArena, type ArenaLease } from './shared_arena.ts';
import { readArrowMetadata } from './arrow_metadata_reader.ts';
import { ArrowTransportSchemas, arrowTransportSchemas } from './arrow_transport_schema.ts';
import { restoreArrowBuffers } from './arrow_buffers.ts';
import { transferableArrowPacket } from './arrow_transport.ts';
import type { ArrowTablePacket } from './arrow_transport_types.ts';
import { ArrowTransportError } from './arrow_transport_error.ts';
import { Table } from './table.ts';
import { DeferredArrow } from './deferred_arrow.ts';

afterEach(() => vi.unstubAllGlobals());

it.each(['arrow', 'descriptors'] as const)(
  'preserves declared row ordering through %s packets',
  (format) => {
    const source = Table.fromArrays({ time: [20, 10], value: [1, 2] }).withOrdering([
      { column: 'time', direction: 'desc', nulls: 'last' },
      { column: 'value', direction: 'asc' },
    ]);
    const packet =
      format === 'arrow' ? source.toArrowPacket(true) : { descriptors: source.toArrowBuffers() };
    const received = Table.fromArrowPacket(
      structuredClone(packet),
      structuredClone(source.meta),
      structuredClone(source.columnMeta),
    );
    expect({
      rows: received.toRecords(),
      ordering: received.ordering,
      meta: received.meta,
    }).toEqual({ rows: source.toRecords(), ordering: source.ordering, meta: source.meta });
  },
);

function read(packet: ArrowTablePacket): ArrowTable {
  return 'arrow' in packet
    ? readArrowMetadata(
        packet.arrow,
        arrowTransportSchemas.receive(packet.arrow.schema, packet.arrow.schema_metadata),
      )
    : restoreArrowBuffers(packet.descriptors);
}

const arena = new SharedArena({
  budgetBytes: 1 << 20,
  segmentBytes: 1 << 20,
  minBlockBytes: 64,
  outsideBytes: () => 0,
});

/** The rows and batch lengths of `table`, for comparing round trips. */
function contents(table: ArrowTable) {
  return {
    rows: table.toArray(),
    batches: table.children.map((column) => column.data.map((batch) => batch.length)),
  };
}

/**
 * Encodes `input` into an arena block and reads it in place, as a worker does,
 * and from an ordinary copy, as the main thread does.
 */
function arenaRoundTrip(input: ArrowTable): void {
  let lease: ArenaLease | null = null;
  const packet = encodeArrowArenaTable(input, (bytes) => {
    lease = arena.allocate(bytes);
    return lease === null ? null : { reference: lease.reference, bytes: lease.bytes() };
  })!;
  const block = (lease as ArenaLease | null)!;
  try {
    const received = structuredClone(packet);
    const view = arena.reader.bytes(received.arena.block);
    const copy = view.slice();
    const inPlace = DeferredArrow.fromArenaBytes(received.arena, view).arrow;
    const copied = DeferredArrow.fromArenaBytes(received.arena, copy).arrow;
    expect(contents(inPlace)).toEqual(contents(input));
    expect(contents(copied)).toEqual(contents(input));
    expect(copied.schema.metadata).toEqual(input.schema.metadata);
    expect(received.arena.block.length).toBe(block.reference.length);
  } finally {
    block.release();
  }
}

function roundTrip(input: ArrowTable): { packet: ArrowTablePacket; output: ArrowTable } {
  const packet = encodeArrowTable(input, true);
  const output = read(structuredClone(packet));
  expect(contents(output)).toEqual(contents(input));
  if (alignedArrowBatches(input)) {
    arenaRoundTrip(input);
  }
  return { packet, output };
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

it('round trips nested values, nulls, bigints, dictionaries and field metadata across batches', () => {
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
  const { packet, output } = roundTrip(input);
  expect('arrow' in packet).toBe(true);
  expect([output.schema.metadata, output.schema.fields[0]!.metadata]).toEqual([
    input.schema.metadata,
    input.schema.fields[0]!.metadata,
  ]);
});

it('preserves dictionary replacements and independent columns with the same source dictionary ID', () => {
  const a = columnFromArray(['one', 'two'], dictionary(utf8()));
  const b = columnFromArray(['three', 'four'], dictionary(utf8()));
  roundTrip(
    tableFromColumns({
      first: new Column([...a.data, ...b.data], a.type),
      second: new Column([...b.data, ...a.data], a.type),
    }),
  );
});

it('preserves all-null dictionary batches and nested dictionaries', () => {
  roundTrip(tableFromArrays({ value: [null, null] }, { types: { value: dictionary(utf8()) } }));
  roundTrip(
    tableFromArrays(
      { values: [['one', null], [], ['two']] },
      { types: { values: list(dictionary(utf8())) } },
    ),
  );
});

it('preserves dictionary deltas', () => {
  const type = dictionary(utf8());
  const Constructor = batchType(type, { useBigInt: true });
  const a = columnFromArray(['first', 'second'], utf8());
  const b = columnFromArray(['third'], utf8());
  const batch = new Constructor({
    type,
    length: 3,
    nullCount: 0,
    values: new Int32Array([0, 2, 1]),
  });
  (batch as Batch<unknown> & { setDictionary(column: Column<unknown>): void }).setDictionary(
    new Column([...a.data, ...b.data], utf8()),
  );
  roundTrip(tableFromColumns({ value: new Column([batch], type) }));
});

it('reads unions, run-end encoded columns and UTF-8 views', () => {
  const a = columnFromArray([7], int32()).data[0]!;
  const b = columnFromArray(['text'], utf8()).data[0]!;
  roundTrip(
    tableFromColumns({
      value: rawColumn(union(1, [int32(), utf8()], [3, 8]), {
        length: 2,
        nullCount: 0,
        typeIds: new Int8Array([8, 3]),
        offsets: new Int32Array([0, 0]),
        children: [a, b],
      }),
    }),
  );
  roundTrip(
    tableFromColumns({
      value: rawColumn(runEndEncoded(int32(), utf8()), {
        length: 4,
        nullCount: 0,
        children: [
          columnFromArray([2, 4], int32()).data[0]!,
          columnFromArray(['a', 'b'], utf8()).data[0]!,
        ],
      }),
    }),
  );
  const text = new TextEncoder().encode('a string longer than twelve bytes');
  const values = new Uint8Array(16);
  new DataView(values.buffer).setInt32(0, text.length, true);
  values.set(text.subarray(0, 4), 4);
  roundTrip(
    tableFromColumns({
      value: rawColumn(utf8View(), { length: 1, nullCount: 0, values, data: [text] }),
    }),
  );
});

it('shares empty readers and preserves padded numeric lengths', () => {
  const empty = new ArrowTable({ fields: [field('value', float64())] }, [
    new Column([], float64()),
  ]);
  const a = roundTrip(empty).output;
  const b = roundTrip(empty).output;
  expect(a.children[0]).toBe(b.children[0]);
  roundTrip(tableFromArrays({ value: [] }, { types: { value: int32() } }));
  const values = new Int32Array([3, 4]);
  const column = rawColumn(int32(), { length: 2, nullCount: 0, values });
  expect(column.data[0]!.values.buffer).toBe(values.buffer);
  expect(roundTrip(tableFromColumns({ value: column })).output.children[0]!.toArray()).toEqual(
    values,
  );
  const padded = rawColumn(int32(), {
    length: 2,
    nullCount: 0,
    values: new Int32Array([3, 4, 99]),
  });
  expect(roundTrip(tableFromColumns({ value: padded })).output.children[0]!.toArray()).toEqual(
    values,
  );
});

it('retains unaligned column boundaries with descriptors', () => {
  const a = columnFromArray([1, 2], int32());
  const b = columnFromArray([3], int32());
  const c = columnFromArray([4], int32());
  expect(
    'descriptors' in
      roundTrip(tableFromColumns({ a, b: new Column([...b.data, ...c.data], int32()) })).packet,
  ).toBe(true);
});

it('publishes newly filled pool slices without recopying previously published columns', () => {
  const pool = new ArrayBuffer(64);
  const early = new Int32Array(pool, 0, 2);
  const late = new Int32Array(pool, 16, 2);
  early.set([10, 20]);
  const a = rawColumn(int32(), { values: early, length: 2, nullCount: 0 });
  const first = encodeArrowTable(tableFromColumns({ a }), true);
  late.set([30, 40]);
  const b = rawColumn(int32(), { values: late, length: 2, nullCount: 0 });
  const second = encodeArrowTable(tableFromColumns({ a, b }), true);
  expect([read(first).toArray(), read(second).toArray()]).toEqual([
    [{ a: 10 }, { a: 20 }],
    [
      { a: 10, b: 30 },
      { a: 20, b: 40 },
    ],
  ]);
  if (!('arrow' in first && 'arrow' in second)) {
    throw new Error('Expected metadata packets');
  }
  expect(second.arrow.buffers).toContain(first.arrow.buffers[0]);
});

it('copies views of arena and shared buffers into self-contained packets', () => {
  const source = tableFromArrays({ id: [1, 2, 3], name: ['x', null, 'z'] }, { maxBatchRows: 2 });
  const leases: ArenaLease[] = [];
  const allocate = (bytes: number) => {
    const lease = arena.allocate(bytes)!;
    leases.push(lease);
    return { reference: lease.reference, bytes: lease.bytes() };
  };
  const input = encodeArrowArenaTable(source, allocate)!.arena;
  const inPlace = DeferredArrow.fromArenaBytes(input, arena.reader.bytes(input.block)).arrow;
  // A result that passes the input's columns through in another order.
  const passed = tableFromColumns({ name: inPlace.getChild('name')!, id: inPlace.getChild('id')! });
  const result = encodeArrowArenaTable(passed, allocate)!.arena;
  const owned = encodeArrowTable(passed, true, true);
  const segment = arena.handle.segments[0]!;
  expect('arrow' in owned && owned.arrow.buffers.every((buffer) => buffer !== segment)).toBe(true);
  // Overwrite the input block: neither copy may read it.
  arena.reader.bytes(input.block).fill(0xff);
  leases[0]!.release();
  const expected = contents(
    tableFromColumns({ name: source.getChild('name')!, id: source.getChild('id')! }),
  );
  expect(
    contents(DeferredArrow.fromArenaBytes(result, arena.reader.bytes(result.block)).arrow),
  ).toEqual(expected);
  expect(contents(read(structuredClone(owned)))).toEqual(expected);
  leases[1]!.release();
});

it('reuses published ordinary columns alongside newly received shared columns', () => {
  const ordinary = columnFromArray([10, 20], int32());
  const first = encodeArrowTable(tableFromColumns({ ordinary }), true);
  const shared = read(first).children[0]!;
  const second = roundTrip(tableFromColumns({ ordinary, shared })).packet;
  expect(read(second).toArray()).toEqual([
    { ordinary: 10, shared: 10 },
    { ordinary: 20, shared: 20 },
  ]);
  if (!('arrow' in first && 'arrow' in second)) {
    throw new Error('Expected metadata packets');
  }
  expect(second.arrow.buffers).toEqual(first.arrow.buffers);
});

it('keeps dynamic schema metadata separate and recovers a schema after eviction', () => {
  const cache = new ArrowTransportSchemas({ max: 1, maxBytes: 4096 });
  const a = tableFromArrays({ value: [1] });
  const b = tableFromArrays({ value: [2] });
  a.schema.metadata = new Map([['time', 'first']]);
  b.schema.metadata = new Map([['time', 'second']]);
  const first = cache.publish(a.schema);
  expect(cache.publish(b.schema)).toBe(first);
  cache.publish(tableFromArrays({ another: ['field'] }).schema);
  expect(cache.receive(structuredClone(first.handle), b.schema.metadata).metadata).toEqual(
    b.schema.metadata,
  );
  const changed = tableFromArrays({ value: [3] });
  changed.schema.fields[0]!.metadata = new Map([['unit', 'seconds']]);
  expect(cache.publish(changed.schema).handle.schema_id).not.toBe(first.handle.schema_id);
});

it('shares one record between schemas with the same field list', () => {
  const cache = new ArrowTransportSchemas();
  const schema = tableFromArrays({ value: [1] }).schema;
  const published = cache.publish(schema);
  const occurrence = { ...schema, metadata: new Map([['time', 'next']]) };
  const received = cache.receive(structuredClone(published.handle), null);
  expect({
    occurrence: cache.publish(occurrence) === published,
    otherVersion: cache.publish({ ...schema, version: Version.V4 }) === published,
    receivedWithoutMetadata: received === published.schema,
    receivedWithMetadata: cache.receive(published.handle, occurrence.metadata).fields,
  }).toEqual({
    occurrence: true,
    otherVersion: false,
    receivedWithoutMetadata: true,
    receivedWithMetadata: published.schema.fields,
  });
});

it('retains an encoded layout through a schema owner after structural cache eviction', () => {
  const cache = new ArrowTransportSchemas({ max: 1, maxBytes: 4096 });
  const owner = {};
  const first = tableFromArrays({ value: [1] }).schema;
  cache.claim(first, owner);
  const encoded = cache.publish(first);
  cache.publish(tableFromArrays({ unrelated: ['evict'] }).schema);
  const next = tableFromArrays({ value: [2] }).schema;
  next.metadata = new Map([['occurrence', 'next']]);
  cache.claim(next, owner);
  expect(cache.publish(next)).toBe(encoded);

  const changed = tableFromArrays({ value: [3] }).schema;
  changed.fields[0]!.metadata = new Map([['unit', 'seconds']]);
  cache.claim(changed, owner);
  expect(cache.publish(changed).handle.schema_id).not.toBe(encoded.handle.schema_id);
});

it('reuses dictionary layouts with different dictionary ids without merging changed physical types', () => {
  const cache = new ArrowTransportSchemas();
  const owner = {};
  const schema = (id: number, indices: ReturnType<typeof int32> | ReturnType<typeof int16>) =>
    tableFromArrays({ value: ['a'] }, { types: { value: dictionary(utf8(), indices, false, id) } })
      .schema;
  const first = schema(10, int32());
  const second = schema(20, int32());
  cache.claim(first, owner);
  cache.claim(second, owner);
  expect(cache.publish(second)).toBe(cache.publish(first));
  const narrower = schema(30, int16());
  cache.claim(narrower, owner);
  expect(cache.publish(narrower).handle.schema_id).not.toBe(cache.publish(first).handle.schema_id);
});

it('checks nested types, nullability and field metadata before reusing an owner layout', () => {
  const cache = new ArrowTransportSchemas();
  const owner = {};
  const schema = (
    type: DataType,
    nullable = true,
    metadata: Map<string, string> | null = null,
  ) => ({
    fields: [field('value', struct([field('child', type, nullable, metadata)]))],
    metadata: null,
  });
  const first = schema(int32());
  cache.claim(first, owner);
  const equal = schema(int32());
  cache.claim(equal, owner);
  expect(cache.publish(equal)).toBe(cache.publish(first));
  for (const changed of [
    schema(int16()),
    schema(int32(), false),
    schema(int32(), true, new Map([['unit', 'ms']])),
  ]) {
    cache.claim(changed, owner);
    expect(cache.publish(changed).handle.schema_id).not.toBe(cache.publish(first).handle.schema_id);
  }
});

it('forwards metadata-only table copies without reading columns and preserves sidecars', () => {
  const source = Table.fromArrays({ value: [1, 2] }).withMeta({ custom: new Map([['key', 3n]]) });
  const packet = structuredClone(source.toArrowPacket(true));
  const received = Table.fromArrowPacket(packet, source.meta, source.columnMeta);
  const read = vi.spyOn(DeferredArrow.prototype, 'arrow', 'get');
  try {
    const annotated = received.withColumnMeta({ value: { label: 'Value' } });
    expect(annotated.toArrowPacket(true)).toBe(packet);
    expect(annotated.toArrowPacket(false)).toBe(packet);
    expect(annotated.meta).toEqual(source.meta);
    expect(annotated.numRows).toBe(2);
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

it('transfers output ownership without detaching source storage', () => {
  const input = tableFromArrays({ value: [1, null, 3] });
  const packet = encodeArrowTable(input, false);
  const transfers = transferableArrowPacket(packet);
  const received = read(structuredClone(packet, { transfer: transfers }));
  expect({
    rows: received.toArray(),
    input: input.toArray(),
    detached: transfers.map((buffer) => buffer.byteLength),
  }).toEqual({
    rows: [{ value: 1 }, { value: null }, { value: 3 }],
    input: [{ value: 1 }, { value: null }, { value: 3 }],
    detached: [0, 0],
  });
  expect(transferableArrowPacket(encodeArrowTable(input, true))).toEqual([]);
});

it('uses cloneable packets without shared memory', () => {
  vi.stubGlobal('SharedArrayBuffer', undefined);
  const { packet } = roundTrip(tableFromArrays({ browser_without_shared_memory: [1, 2] }));
  if (!('arrow' in packet)) {
    throw new Error('Expected metadata packet');
  }
  expect(
    [packet.arrow.metadata, packet.arrow.schema.buffer, ...packet.arrow.buffers].every(
      (buffer) => buffer instanceof ArrayBuffer,
    ),
  ).toBe(true);
});

it('rejects truncated metadata and invalid buffer regions', () => {
  const packet = encodeArrowTable(tableFromArrays({ value: [1, 2] }), false);
  if (!('arrow' in packet)) {
    throw new Error('Expected metadata packet');
  }
  expect(() =>
    read({ arrow: { ...packet.arrow, metadata: packet.arrow.metadata.slice(0, 9) } }),
  ).toThrow(ArrowTransportError);
  expect(() => read({ arrow: { ...packet.arrow, buffers: [] } })).toThrow(ArrowTransportError);
});
