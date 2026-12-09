import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { crossTable } from '@noemata/table/ops/cross.ts';

describe('crossTable', () => {
  test('produces the cartesian product, left iterates slower', () => {
    const l = Table.fromArrays({ a: [1, 2] });
    const r = Table.fromArrays({ b: ['x', 'y'] });
    expect([...crossTable(l, r)]).toEqual([
      { a: 1, b: 'x' },
      { a: 1, b: 'y' },
      { a: 2, b: 'x' },
      { a: 2, b: 'y' },
    ]);
  });

  test('renames right-side columns on name collision', () => {
    const l = Table.fromArrays({ k: [1, 2] });
    const r = Table.fromArrays({ k: ['a', 'b'] });
    const out = crossTable(l, r);
    expect(out.names).toEqual(['k', 'k_right']);
    expect([...out]).toEqual([
      { k: 1, k_right: 'a' },
      { k: 1, k_right: 'b' },
      { k: 2, k_right: 'a' },
      { k: 2, k_right: 'b' },
    ]);
  });

  test('handles empty inputs', () => {
    const l = Table.fromArrays({ a: [] });
    const r = Table.fromArrays({ b: [1] });
    expect([...crossTable(l, r)]).toEqual([]);
  });

  test('preserves bigint extraction on both sides', () => {
    const left = Table.fromArrays({ left: [9007199254740993n] });
    const right = Table.fromArrays({ right: [9007199254740995n] });

    expect(crossTable(left, right).toRecords()).toEqual([
      { left: 9007199254740993n, right: 9007199254740995n },
    ]);
  });

  test('propagates per-column metadata, renaming right on collision', () => {
    const l = Table.fromArrays({ k: [1] }).withColumnMeta({ k: { format: 'bytes' } });
    const r = Table.fromArrays({ k: ['x'] }).withColumnMeta({ k: { format: 'percent' } });
    const out = crossTable(l, r);
    expect(out.columnMeta).toEqual({
      k: { format: 'bytes' },
      k_right: { format: 'percent' },
    });
  });
});
