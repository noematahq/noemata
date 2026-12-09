import { describe, expect, test } from 'vitest';
import {
  adaptArrowColumn,
  adaptArrowTable,
  type ArrowColumnLike,
  type ArrowTableLike,
} from './arrow_adapter.ts';

function makeColumn(values: unknown[], nullCount = 0): ArrowColumnLike {
  return {
    type: 'mock',
    length: values.length,
    nullCount,
    toArray: () => values,
    [Symbol.iterator]: () => values[Symbol.iterator](),
  };
}

interface AdaptedColumn {
  type: unknown;
  length: number;
  nullCount: number;
  toArray(): unknown;
  toJSON(): unknown;
  [Symbol.iterator](): Iterator<unknown>;
}

interface AdaptedTable {
  schema: { fields: unknown[] };
  numRows: number;
  getChild(name: string): AdaptedColumn | null;
  toArray(): unknown;
  [Symbol.iterator](): Iterator<unknown>;
}

describe('adaptArrowColumn', () => {
  test('exposes Plot-expected surface area, including toJSON', () => {
    const column = makeColumn([1, 2, 3], 0);
    const adapted = adaptArrowColumn(column) as AdaptedColumn;

    expect(adapted.type).toBe('mock');
    expect(adapted.length).toBe(3);
    expect(adapted.nullCount).toBe(0);
    expect(adapted.toArray()).toEqual([1, 2, 3]);
    expect(adapted.toJSON()).toEqual([1, 2, 3]);
    expect([...adapted]).toEqual([1, 2, 3]);
  });

  test('toJSON preserves nulls (Flechette toArray returns them already)', () => {
    const column = makeColumn([1, null, 3], 1);
    const adapted = adaptArrowColumn(column) as AdaptedColumn;
    expect(adapted.nullCount).toBe(1);
    expect(adapted.toJSON()).toEqual([1, null, 3]);
  });
});

describe('adaptArrowTable', () => {
  function makeTable(columns: Record<string, ArrowColumnLike>): ArrowTableLike {
    const rows = Array.from({ length: Object.values(columns)[0]?.length ?? 0 }, (_, i) =>
      Object.fromEntries(
        Object.entries(columns).map(([k, c]) => [k, (c.toArray() as unknown[])[i]]),
      ),
    );
    return {
      schema: { fields: Object.keys(columns).map((name) => ({ name })) },
      numRows: rows.length,
      getChild: (name) => columns[name] ?? null,
      toArray: () => rows,
      [Symbol.iterator]: () => rows[Symbol.iterator](),
    };
  }

  test('forwards schema, numRows, toArray, and iteration', () => {
    const table = makeTable({ a: makeColumn([1, 2]), b: makeColumn(['x', 'y']) });
    const adapted = adaptArrowTable(table) as AdaptedTable;

    expect(adapted.schema).toEqual({ fields: [{ name: 'a' }, { name: 'b' }] });
    expect(adapted.numRows).toBe(2);
    expect(adapted.toArray()).toEqual([
      { a: 1, b: 'x' },
      { a: 2, b: 'y' },
    ]);
    expect([...adapted]).toEqual([
      { a: 1, b: 'x' },
      { a: 2, b: 'y' },
    ]);
  });

  test('getChild adapts the returned column', () => {
    const table = makeTable({ a: makeColumn([1, 2]) });
    const adapted = adaptArrowTable(table) as AdaptedTable;
    const child = adapted.getChild('a');
    expect(child).not.toBeNull();
    expect(child?.toJSON()).toEqual([1, 2]);
  });

  test('getChild returns null when the column is missing', () => {
    const table = makeTable({ a: makeColumn([1]) });
    const adapted = adaptArrowTable(table) as AdaptedTable;
    expect(adapted.getChild('missing')).toBeNull();
  });
});
