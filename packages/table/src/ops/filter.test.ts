import { describe, expect, test } from 'vitest';
import { columnFromArray, bool as arrowBool } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { filterTable } from '@noemata/table/ops/filter.ts';

describe('filterTable', () => {
  test('keeps rows matching a callable predicate', () => {
    const t = Table.fromArrays({ x: [1, 2, 3, 4] });
    expect([...filterTable(t, (row) => (row.x as number) > 2)]).toEqual([{ x: 3 }, { x: 4 }]);
  });

  test('multi-key callable predicate', () => {
    const t = Table.fromArrays({ x: [1, 2, 3, 4], y: [10, 20, 30, 40] });
    expect([...filterTable(t, (row) => (row.x as number) > 1 && (row.y as number) < 40)]).toEqual([
      { x: 2, y: 20 },
      { x: 3, y: 30 },
    ]);
  });

  test('callable receives the row index', () => {
    const t = Table.fromArrays({ x: [10, 20, 30, 40] });
    expect([...filterTable(t, (_row, i) => i % 2 === 0)]).toEqual([{ x: 10 }, { x: 30 }]);
  });

  test('falsy predicate values drop the row (SQL WHERE semantics)', () => {
    const t = Table.fromArrays({ x: [1, null, 2, null] });
    expect([...filterTable(t, (row) => row.x != null && (row.x as number) > 0)]).toEqual([
      { x: 1 },
      { x: 2 },
    ]);
  });

  test('accepts a Column wrapper as a mask', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const mask = new Column(columnFromArray([false, true, true], arrowBool()));
    expect([...filterTable(t, mask)]).toEqual([{ x: 2 }, { x: 3 }]);
  });

  test('column mask: only `=== true` keeps the row', () => {
    // Null cells drop (Policy A null-as-false in filter context).
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const mask = new Column(columnFromArray([true, null, true], arrowBool()));
    expect([...filterTable(t, mask)]).toEqual([{ x: 1 }, { x: 3 }]);
  });

  test('returns same instance when every row is kept', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    expect(filterTable(t, () => true)).toBe(t);
  });

  test('preserves per-column metadata', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] }).withColumnMeta({
      x: { format: 'bytes' },
    });
    expect(filterTable(t, (row) => (row.x as number) >= 2).columnMeta).toEqual({
      x: { format: 'bytes' },
    });
  });
});
