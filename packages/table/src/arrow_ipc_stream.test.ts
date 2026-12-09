import { expect, it } from 'vitest';
import {
  Column,
  Table,
  batchType,
  bool,
  columnFromArray,
  decimal,
  dictionary,
  field,
  int32,
  list,
  map,
  struct,
  tableFromArrays,
  tableFromColumns,
  tableFromIPC,
  tableToIPC,
  union,
  runEndEncoded,
  utf8View,
  type Batch,
  type DataType,
  timestamp,
  uint64,
  utf8,
} from '@uwdata/flechette';
import { writeArrowIPCStream } from './arrow_ipc_stream.ts';
import { ARROW_READ_OPTIONS } from './arrow_read_options.ts';

it('matches Flechette bytes across cached schemas, changing metadata and record batches', () => {
  const types = {
    nested: struct([field('id', uint64()), field('names', list(utf8()))]),
    entries: map(utf8(), int32()),
    label: dictionary(utf8()),
    present: bool(),
    amount: decimal(12, 2),
    at: timestamp(),
  };
  for (const metadata of ['', 'first', 'longer — metadata 日本語', 'short']) {
    const table = tableFromArrays(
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
    table.schema.fields[0]!.metadata = new Map([['nested', 'field metadata']]);
    table.schema.metadata = new Map([['checkpoint', metadata]]);
    const expected = tableToIPC(table, { format: 'stream' });
    const bytes = writeArrowIPCStream(table);
    expect(bytes).toEqual(expected);
    expect(tableFromIPC(bytes, ARROW_READ_OPTIONS).toArray()).toEqual(table.toArray());
    expect(writeArrowIPCStream(table)).toEqual(expected);
  }
});

it('keeps different dictionary sharing layouts separate within one schema layout', () => {
  const shared = columnFromArray(['one', 'two'], dictionary(utf8()));
  const separate = columnFromArray(['three', 'four'], dictionary(utf8()));
  for (const columns of [
    [shared, shared],
    [shared, separate],
    [shared, shared],
  ]) {
    const table = tableFromColumns([
      ['a', columns[0]!],
      ['b', columns[1]!],
    ]);
    expect(writeArrowIPCStream(table)).toEqual(tableToIPC(table, { format: 'stream' }));
  }
});

it('keeps field names, metadata and nullability in cached schema identity', () => {
  const column = columnFromArray([1, 2], int32());
  for (const [name, nullable, label] of [
    ['a', true, 'first'],
    ['b', false, 'second'],
    ['a', true, 'last'],
  ] as const) {
    const table = new Table(
      { fields: [field(name, column.type, nullable, new Map([['label', label]]))] },
      [column],
    );
    expect(writeArrowIPCStream(table)).toEqual(tableToIPC(table, { format: 'stream' }));
  }
});

it('matches empty schemas, empty dictionaries and nested dictionaries', () => {
  const tables = [
    tableFromColumns([]),
    tableFromArrays({ value: [] }, { types: { value: dictionary(utf8()) } }),
    tableFromArrays({ value: [null, null] }, { types: { value: dictionary(utf8()) } }),
    tableFromArrays(
      { value: [['one', null], [], ['two']] },
      { types: { value: list(dictionary(utf8())) } },
    ),
    new Table({ fields: [field('empty', int32())] }, [new Column([], int32())]),
  ];
  for (const table of tables) {
    for (const metadata of [null, new Map([['empty', 'schema']])]) {
      table.schema.metadata = metadata;
      expect(writeArrowIPCStream(table)).toEqual(tableToIPC(table, { format: 'stream' }));
    }
  }
});

/** A physical batch for layouts without a Flechette value builder. */
function rawColumn(
  type: DataType,
  storage: Omit<ConstructorParameters<typeof Batch>[0], 'type'> & {
    typeIds?: Int8Array;
    data?: Uint8Array[];
  },
): Column<unknown> {
  const Constructor: new (options: ConstructorParameters<typeof Batch>[0]) => Batch<unknown> =
    batchType(type, ARROW_READ_OPTIONS);
  return new Column([new Constructor({ validity: new Uint8Array(0), ...storage, type })], type);
}

it('matches union, run-end encoded and variadic UTF-8 buffer layouts', () => {
  const text = new TextEncoder().encode('a string longer than twelve bytes');
  const values = new Uint8Array(16);
  new DataView(values.buffer).setInt32(0, text.length, true);
  values.set(text.subarray(0, 4), 4);
  const columns = [
    rawColumn(union(1, [int32(), utf8()], [3, 8]), {
      length: 2,
      nullCount: 0,
      typeIds: new Int8Array([8, 3]),
      offsets: new Int32Array([0, 0]),
      children: [
        columnFromArray([7], int32()).data[0]!,
        columnFromArray(['text'], utf8()).data[0]!,
      ],
    }),
    rawColumn(runEndEncoded(int32(), utf8()), {
      length: 4,
      nullCount: 0,
      children: [
        columnFromArray([2, 4], int32()).data[0]!,
        columnFromArray(['a', 'b'], utf8()).data[0]!,
      ],
    }),
    rawColumn(utf8View(), { length: 1, nullCount: 0, values, data: [text] }),
  ];
  for (const value of columns) {
    const table = tableFromColumns({ value });
    expect(writeArrowIPCStream(table)).toEqual(tableToIPC(table, { format: 'stream' }));
  }
});

it('matches dictionary deltas and recomputes evicted sharing layouts', () => {
  const type = dictionary(utf8());
  const source = columnFromArray(['first', 'second'], type);
  const batch = source.data[0]! as Batch<unknown> & {
    setDictionary(column: Column<unknown>): void;
  };
  const first = columnFromArray(['first'], type.dictionary);
  const second = columnFromArray(['second'], type.dictionary);
  batch.setDictionary(new Column([...first.data, ...second.data], first.type));
  const delta = tableFromColumns({ value: source });
  const expected = tableToIPC(delta, { format: 'stream' });
  expect(writeArrowIPCStream(delta)).toEqual(expected);
  const columns = ['a', 'b', 'c', 'd'].map((value) => columnFromArray([value], dictionary(utf8())));
  for (const layout of [
    [0, 0, 0, 0],
    [0, 0, 0, 1],
    [0, 0, 1, 1],
    [0, 1, 0, 1],
    [0, 1, 2, 3],
    [0, 1, 2, 2],
    [0, 0, 0, 0],
  ]) {
    const table = tableFromColumns(
      layout.map((index, field) => [`field${field}`, columns[index]!]),
    );
    expect(writeArrowIPCStream(table)).toEqual(tableToIPC(table, { format: 'stream' }));
  }
});
