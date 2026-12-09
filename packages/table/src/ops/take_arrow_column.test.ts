import { describe, expect, test } from 'vitest';
import {
  binary,
  bool,
  Column as ArrowColumn,
  columnFromArray,
  dateDay,
  decimal,
  decimal32,
  dictionary,
  fixedSizeBinary,
  float16,
  float32,
  float64,
  int16,
  int32,
  int64,
  int8,
  list,
  struct,
  tableFromColumns,
  field,
  timestamp,
  TimeUnit,
  uint32,
  uint64,
  uint8,
  utf8,
} from '@uwdata/flechette';
import type { Batch, DataType } from '@uwdata/flechette';
import { arrowBatch } from '@noemata/table/arrow_batch.ts';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { gatherValues } from '@noemata/table/ops/_gather.ts';
import { sliceArrowColumn, takeArrowColumn } from '@noemata/table/ops/take_arrow_column.ts';
import { Table } from '@noemata/table/table.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';

const ROWS = 20;

/** Generates a column value for `row`; rows where `row % 4 === 1` are null. */
type Generate = (row: number) => unknown;

const encoder = new TextEncoder();
const strings = ['', 'a', 'grüße', '日本語テキスト', 'x'.repeat(100), '🙂 emoji', 'b'];

const cases: { name: string; type: DataType; value: Generate }[] = [
  { name: 'int8', type: int8(), value: (row) => row - 10 },
  { name: 'int16', type: int16(), value: (row) => row * 1000 - 5000 },
  { name: 'int32', type: int32(), value: (row) => row * 100_000 - 1 },
  { name: 'uint8', type: uint8(), value: (row) => row * 12 },
  { name: 'uint32', type: uint32(), value: (row) => row * 200_000_000 },
  { name: 'int64', type: int64(), value: (row) => BigInt(row) * 9007199254740993n - 7n },
  { name: 'uint64', type: uint64(), value: (row) => BigInt(row) * 18446744073709551n },
  { name: 'float16', type: float16(), value: (row) => row / 4 },
  { name: 'float32', type: float32(), value: (row) => row / 8 },
  { name: 'float64', type: float64(), value: (row) => (row === 3 ? Number.NaN : row * Math.PI) },
  { name: 'bool', type: bool(), value: (row) => row % 3 === 0 },
  { name: 'utf8', type: utf8(), value: (row) => strings[row % strings.length] },
  {
    name: 'binary',
    type: binary(),
    value: (row) => encoder.encode(strings[row % strings.length]),
  },
  {
    name: 'fixed-size binary',
    type: fixedSizeBinary(3),
    value: (row) => new Uint8Array([row, row + 1, row + 2]),
  },
  {
    name: 'timestamp',
    type: timestamp(TimeUnit.MILLISECOND, 'Europe/Amsterdam'),
    value: (row) => 1_700_000_000_000 + row * 1000,
  },
  { name: 'date', type: dateDay(), value: (row) => row * 86_400_000 },
  { name: 'decimal32', type: decimal32(9, 2), value: (row) => row * 1.25 },
  { name: 'decimal128', type: decimal(30, 3, 128), value: (row) => row * 1000.125 - 3 },
  {
    name: 'dictionary',
    type: dictionary(utf8(), int32()),
    value: (row) => strings[(row * 3) % strings.length],
  },
  {
    name: 'dictionary with uint8 indices',
    type: dictionary(utf8(), uint8()),
    value: (row) => `v${row % 5}`,
  },
];

const selections: { name: string; indices: ArrayLike<number> }[] = [
  { name: 'empty', indices: [] },
  { name: 'one row', indices: [7] },
  { name: 'reversed', indices: Array.from({ length: ROWS }, (_, row) => ROWS - 1 - row) },
  { name: 'repeated', indices: [0, 0, 5, 5, 5, 19, 0] },
  { name: 'out of range', indices: [-1, 3, ROWS, 4, ROWS + 5] },
  { name: 'only out of range', indices: [ROWS, -3] },
  { name: 'typed', indices: Int32Array.from([2, 9, 11, 2]) },
  {
    name: 'scattered',
    indices: Uint32Array.from({ length: 50 }, (_, row) => (row * 7919) % ROWS),
  },
];

const ranges: [number, number][] = [
  [0, ROWS],
  [0, 5],
  [1, 4],
  [2, 17],
  [8, 16],
  [5, 5],
];

function source(type: DataType, value: Generate, maxBatchRows?: number): ArrowColumn<unknown> {
  const values = Array.from({ length: ROWS }, (_, row) => (row % 4 === 1 ? null : value(row)));
  return columnFromArray(values, type, { useBigInt: true, maxBatchRows });
}

/** Rebuilds a column from the values selected by the previous take path. */
function reference(column: ArrowColumn<unknown>, type: DataType, indices: ArrayLike<number>) {
  return columnFromArrayWithBigIntExtraction(gatherValues(column, indices), type);
}

function serialize(column: ArrowColumn<unknown> | null) {
  if (column === null) {
    return null;
  }
  return {
    type: column.type,
    length: column.length,
    nullCount: column.nullCount,
    batches: column.data.map((batch) => batch.constructor.name),
    values: Array.from(column),
  };
}

/**
 * Uses source values because rebuilding Decimal32 from numbers changes them.
 */
function expected(column: ArrowColumn<unknown>, type: DataType, indices: ArrayLike<number>) {
  return { ...serialize(reference(column, type, indices)), values: gatherValues(column, indices) };
}

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start }, (_, index) => start + index);
}

describe.each([
  { layout: 'one batch', maxBatchRows: undefined },
  { layout: 'several batches', maxBatchRows: 6 },
])('over $layout', ({ maxBatchRows }) => {
  describe.each(cases)('$name', ({ type, value }) => {
    const column = source(type, value, maxBatchRows);

    test.each(selections)('take with $name indices matches rebuilt output', ({ indices }) => {
      const taken = takeArrowColumn(column, type, { indices, start: 0, length: indices.length });
      expect(serialize(taken)).toEqual(expected(column, type, indices));
    });

    test.each(ranges)('slice [%i, %i) matches rebuilt output', (start, end) => {
      expect(serialize(sliceArrowColumn(column, type, start, end))).toEqual(
        expected(column, type, range(start, end)),
      );
    });
  });
});

test('returns null rows when the source column has no batches', () => {
  const empty = new ArrowColumn<unknown>([], int32());
  expect(
    serialize(takeArrowColumn(empty, int32(), { indices: [0, 2], start: 0, length: 2 })),
  ).toEqual(expected(empty, int32(), [0, 2]));
});

test('returns null for unsupported column types', () => {
  const lists = columnFromArray([[1], [2, 3]], list(int32()));
  const structs = columnFromArray([{ a: 1 }], struct([field('a', int32())]));
  const selection = { indices: [0], start: 0, length: 1 };
  expect(takeArrowColumn(lists, lists.type, selection)).toBeNull();
  expect(takeArrowColumn(structs, structs.type, selection)).toBeNull();
  expect(sliceArrowColumn(lists, lists.type, 0, 1)).toBeNull();
});

describe('dictionary', () => {
  const type = dictionary(utf8(), int32());
  const column = columnFromArray(['a', 'b', 'c', 'a', 'b', 'c', 'a', 'b'], type);
  const sourceDictionary = (column.data[0] as Batch<unknown> & { dictionary: ArrowColumn<unknown> })
    .dictionary;
  const dictionaryOf = (taken: ArrowColumn<unknown> | null) =>
    (taken!.data[0] as Batch<unknown> & { dictionary: ArrowColumn<unknown> }).dictionary;

  test('keeps the source dictionary when its entry count fits the result row count', () => {
    const taken = takeArrowColumn(column, type, { indices: [7, 1, 0], start: 0, length: 3 });
    expect(dictionaryOf(taken)).toBe(sourceDictionary);
    expect(dictionaryOf(sliceArrowColumn(column, type, 2, 6))).toBe(sourceDictionary);
  });

  test('compacts the dictionary to used entries in first-use order', () => {
    const taken = takeArrowColumn(column, type, { indices: [2, 5], start: 0, length: 2 });
    expect(Array.from(dictionaryOf(taken))).toEqual(['c']);
    expect(Array.from(taken!)).toEqual(['c', 'c']);
    expect(Array.from(dictionaryOf(sliceArrowColumn(column, type, 1, 3)))).toEqual(['b', 'c']);
  });
});

describe('slice views', () => {
  test('views value buffers for a range within one batch', () => {
    const column = columnFromArray(range(0, 32), int32());
    const sliced = sliceArrowColumn(column, int32(), 3, 9)!;
    expect(sliced.data[0]!.values!.buffer).toBe(column.data[0]!.values!.buffer);
    expect(Array.from(sliced)).toEqual(range(3, 9));
  });

  test('views string bytes and rebases offsets for a range within one batch', () => {
    const column = columnFromArray(['ab', 'cde', 'f', 'gh'], utf8());
    const sliced = sliceArrowColumn(column, utf8(), 1, 3)!;
    expect(sliced.data[0]!.values!.buffer).toBe(column.data[0]!.values!.buffer);
    expect(Array.from(sliced.data[0]!.offsets as Int32Array)).toEqual([0, 3, 4]);
    expect(Array.from(sliced)).toEqual(['cde', 'f']);
  });

  test('copies a range spanning batches into one batch', () => {
    const column = columnFromArray(range(0, 12), int32(), { maxBatchRows: 5 });
    const sliced = sliceArrowColumn(column, int32(), 3, 9)!;
    expect(sliced.data).toHaveLength(1);
    expect(Array.from(sliced)).toEqual(range(3, 9));
  });
});

describe('within a table buffer scope', () => {
  test('copies unshared buffers so detaching the result leaves the source intact', () => {
    const input = Table.fromArrays({ n: range(0, 16), s: range(0, 16).map(String) });
    let viewsSource: boolean;
    {
      using _scope = new TableBufferScope();
      const sliced = input.slice(2, 10).toArrow();
      const taken = input.take([3, 1]).toArrow();
      viewsSource =
        sliced.getChild('n').data[0]!.values!.buffer ===
          input.toArrow().getChild('n').data[0]!.values!.buffer ||
        sliced.getChild('s').data[0]!.values!.buffer ===
          input.toArrow().getChild('s').data[0]!.values!.buffer;
      expect(Array.from(taken.getChild('n'))).toEqual([3, 1]);
    }
    expect(viewsSource).toBe(false);
    expect(input.toRecords().slice(14)).toEqual([
      { n: 14, s: '14' },
      { n: 15, s: '15' },
    ]);
  });

  test('views shared buffers that the scope leaves attached', () => {
    const values = new Int32Array(new SharedArrayBuffer(16 * 4));
    values.set(range(0, 16));
    const input = Table.fromArrow(
      tableFromColumns({
        n: new ArrowColumn(
          [
            arrowBatch(
              { type: int32(), length: 16, nullCount: 0, validity: new Uint8Array(0), values },
              null,
            ),
          ],
          int32(),
        ),
      }),
    );
    {
      using _scope = new TableBufferScope();
      const sliced = input.slice(4, 8).toArrow().getChild('n');
      expect(sliced.data[0]!.values!.buffer).toBe(values.buffer);
    }
    expect(Array.from(input.getChild('n'))).toEqual(range(0, 16));
  });
});
