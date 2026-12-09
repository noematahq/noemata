import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { sliceTable } from '@noemata/table/ops/slice.ts';

describe('sliceTable', () => {
  test('returns the requested half-open range', () => {
    const t = Table.fromArrays({ x: [10, 20, 30, 40] });
    expect([...sliceTable(t, 1, 3)]).toEqual([{ x: 20 }, { x: 30 }]);
  });

  test('end defaults to numRows', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    expect([...sliceTable(t, 1)]).toEqual([{ x: 2 }, { x: 3 }]);
  });

  test('clamps out-of-bounds indices', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    expect([...sliceTable(t, -5, 100)]).toEqual([{ x: 1 }, { x: 2 }, { x: 3 }]);
  });

  test('inverted range yields empty table', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    expect([...sliceTable(t, 2, 1)]).toEqual([]);
    expect(sliceTable(t, 2, 1).names).toEqual(['x']);
  });
});
