import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { groupbyTable } from '@noemata/table/ops/groupby.ts';

describe('groupbyTable', () => {
  test('partitions by a single key, preserves source order', () => {
    const t = Table.fromArrays({ g: ['a', 'b', 'a', 'b', 'a'] });
    const grouped = groupbyTable(t, ['g']);
    expect(grouped.groups.map((g) => g.key)).toEqual([['a'], ['b']]);
    expect(grouped.groups.map((g) => g.indices)).toEqual([
      Int32Array.of(0, 2, 4),
      Int32Array.of(1, 3),
    ]);
    expect(
      grouped.groups.map((g) => [
        g.indices.buffer === grouped.groups[0]!.indices.buffer,
        g.indices.byteOffset,
      ]),
    ).toEqual([
      [true, 0],
      [true, 12],
    ]);
  });

  test('partitions by multiple keys', () => {
    const t = Table.fromArrays({ a: [1, 1, 2, 1], b: ['x', 'y', 'x', 'x'] });
    const grouped = groupbyTable(t, ['a', 'b']);
    expect(grouped.groups.map((g) => g.key)).toEqual([
      [1, 'x'],
      [1, 'y'],
      [2, 'x'],
    ]);
  });

  test('nulls form their own group', () => {
    const t = Table.fromArrays({ g: [1, null, 1, null, 2] });
    const grouped = groupbyTable(t, ['g']);
    expect(grouped.groups.map((g) => g.key)).toEqual([[1], [null], [2]]);
    expect(grouped.groups.map((g) => g.indices.length)).toEqual([2, 2, 1]);
  });

  test('throws on empty keys', () => {
    const t = Table.fromArrays({ x: [1] });
    expect(() => groupbyTable(t, [])).toThrow(/at least one key/);
  });

  test('throws on unknown key', () => {
    const t = Table.fromArrays({ x: [1] });
    expect(() => groupbyTable(t, ['missing'])).toThrow(/no column named/);
  });
});
