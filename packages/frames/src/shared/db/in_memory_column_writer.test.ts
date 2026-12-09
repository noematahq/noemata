import { describe, expect, it } from 'vitest';
import {
  columnFromArray,
  field,
  Table as ArrowTable,
  tableToIPC,
  type Column as ArrowColumn,
} from '@uwdata/flechette';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';
import { inMemoryArrowType } from './in_memory_arrow_type.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import { InMemoryColumnWriterError } from './in_memory_column_writer_errors.ts';

const scalar = (value: InMemoryValueType['value'], nullable = true): InMemoryValueType => ({
  value,
  nullable,
});

/** The column a writer builds from `cells`, and the column `columnFromArray` builds. */
function build(type: InMemoryValueType, cells: readonly unknown[]) {
  const writer = inMemoryColumnWriter(type, cells.length);
  for (const cell of cells) {
    writer.add(cell);
  }
  return {
    written: writer.finish(),
    expected: columnFromArray([...cells], inMemoryArrowType(type), { useBigInt: true }),
  };
}

function describeColumn(column: ArrowColumn<unknown>) {
  return {
    type: column.type,
    length: column.length,
    nullCount: column.nullCount,
    batches: column.data.map((batch) => ({
      class: batch.constructor.name,
      validity: batch.validity?.length,
      values: batch.values?.length,
      offsets: batch.offsets?.length,
    })),
    cells: Array.from({ length: column.length }, (_, row) => column.at(row)),
    ipc: tableToIPC(new ArrowTable({ fields: [field('c', column.type)] }, [column]), {}),
  };
}

/** Runs `work` with a table buffer scope when `open` is true. */
function inScope<T>(open: boolean, work: () => T): T {
  if (!open) {
    return work();
  }
  using _scope = new TableBufferScope();
  return work();
}

/** Returns deterministic pseudo-random numbers in [0, 1) from `seed`. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const ascii = Array.from({ length: 40 }, (_, row) => `service-${row}-${'x'.repeat(row)}`);
const strings = [
  '',
  'a',
  'abcdefgh',
  'ü€𝄞',
  'mixed ✓ text',
  'a\ud800',
  '\udc00b',
  'x😀y',
  `${'x'.repeat(40)}ü`,
  '€'.repeat(50),
  ...ascii,
];

/** Supported types and the values used to generate their test cells. */
const TYPES: [string, InMemoryValueType, readonly unknown[]][] = [
  ['Int8', scalar({ integer: { bits: 8, signed: true } }), [1, -128, 127, 0]],
  ['UInt8', scalar({ integer: { bits: 8, signed: false } }), [0, 255, 7]],
  ['Int16', scalar({ integer: { bits: 16, signed: true } }), [-32768, 32767, 3]],
  ['UInt16', scalar({ integer: { bits: 16, signed: false } }), [65535, 0, 9]],
  ['Int32', scalar({ integer: { bits: 32, signed: true } }), [-1, 2 ** 31 - 1, -(2 ** 31)]],
  ['UInt32', scalar({ integer: { bits: 32, signed: false } }), [2 ** 32 - 1, 7]],
  ['Int64', scalar({ integer: { bits: 64, signed: true } }), [-(2n ** 63n), 2n ** 63n - 1n, 5n, 3]],
  ['UInt64', scalar({ integer: { bits: 64, signed: false } }), [2n ** 64n - 1n, 0n, 12]],
  ['Float32', scalar({ float: { bits: 32 } }), [1.5, NaN, -0, Infinity, 3.4e38]],
  ['Float64', scalar({ float: { bits: 64 } }), [-Infinity, -0, NaN, 0.1, Number.MIN_VALUE]],
  ['Bool', scalar({ boolean: {} }), [true, false]],
  [
    'Timestamp',
    scalar({ temporal: { unit: 'millisecond', timezone: 'Europe/Amsterdam' } }),
    [0, -1, 1.7e12, 8.64e15],
  ],
  ['String', scalar({ string: {} }), strings],
  ['List', scalar({ list: { element: scalar({ string: {} }) } }), [['a', null], [], ['b']]],
];

/** Row counts around bitmap bytes, 8-byte padding, and Flechette's 512-element growth step. */
const ROWS = [1, 2, 7, 8, 9, 63, 64, 65, 513, 5000];

describe.each([true, false])('with table buffer scope enabled: %s', (open) => {
  describe.each(TYPES)('%s', (_, type, values) => {
    it.each(ROWS)('builds %i generated cells as columnFromArray does', (rows) => {
      const next = random(rows);
      // A third of the generated columns have no nulls; another third has only nulls at a few rows.
      const nulls = rows % 3 === 0 ? 0 : rows % 3 === 1 ? 0.5 : 0.05;
      const cells = Array.from({ length: rows }, () =>
        next() < nulls ? null : values[Math.floor(next() * values.length)],
      );
      inScope(open, () => {
        const { written, expected } = build(type, cells);
        expect(describeColumn(written)).toEqual(describeColumn(expected));
      });
    });
  });

  it.each([
    ['no null', [1, 2, 3, 4, 5, 6, 7, 8, 9]],
    ['a null first', [null, 2, 3, 4, 5, 6, 7, 8, 9]],
    ['a null after the first byte', [1, 2, 3, 4, 5, 6, 7, 8, 9, null, 11]],
    ['only nulls', [null, null, null]],
  ])('builds the validity of a column with %s', (_, cells) => {
    inScope(open, () => {
      const { written, expected } = build(scalar({ integer: { bits: 32, signed: true } }), cells);
      expect(describeColumn(written)).toEqual(describeColumn(expected));
    });
  });

  it('returns one empty column object for each Arrow type', () => {
    const type = scalar({ string: {} });
    inScope(open, () => {
      expect(inMemoryColumnWriter(type, 0).finish()).toBe(inMemoryColumnWriter(type, 0).finish());
    });
  });

  it('builds an empty column without batches, as columnFromArray does', () => {
    inScope(open, () => {
      const { written, expected } = build(scalar({ string: {} }), []);
      expect(describeColumn(written)).toEqual(describeColumn(expected));
    });
  });
});

it('sizes the buffers of a column written inside a table buffer scope', () => {
  using _scope = new TableBufferScope();
  const numbers = inMemoryColumnWriter(scalar({ float: { bits: 64 } }), 9);
  const text = inMemoryColumnWriter(scalar({ string: {} }), 2);
  for (let row = 0; row < 9; row += 1) {
    numbers.add(row);
  }
  text.add('a');
  text.add('€'.repeat(20));
  const [values, bytes] = [numbers.finish(), text.finish()].map(
    (column) => column.data[0]!.values!.byteLength,
  );
  expect({ values, bytes }).toEqual({ values: 9 * 8, bytes: 64 });
});

it('rejects more or fewer cells than its row count inside a table buffer scope', () => {
  using _scope = new TableBufferScope();
  const type = scalar({ integer: { bits: 32, signed: true } });
  const full = inMemoryColumnWriter(type, 1);
  full.add(1);
  const short = inMemoryColumnWriter(type, 2);
  short.add(1);
  expect(() => full.add(2)).toThrow(
    new InMemoryColumnWriterError('An in-memory column writer for 1 rows received another cell.'),
  );
  expect(() => short.finish()).toThrow(
    new InMemoryColumnWriterError('An in-memory column writer for 2 rows received 1 cells.'),
  );
});
