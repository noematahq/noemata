import { describe, expect, test } from 'vitest';
import { float64, int64 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { deriveTable } from '@noemata/table/ops/derive.ts';
import { mapTable } from '@noemata/table/ops/map.ts';

describe('mapTable', () => {
  test('replaces an existing column in place with a callable', () => {
    const t = Table.fromArrays({ x: [1, 2, 3], y: ['a', 'b', 'c'] });
    const out = mapTable(t, { x: { fn: (row) => (row.x as number) * 10 } });
    expect(out.names).toEqual(['x', 'y']);
    expect([...out]).toEqual([
      { x: 10, y: 'a' },
      { x: 20, y: 'b' },
      { x: 30, y: 'c' },
    ]);
  });

  test('null-fills via a callable', () => {
    const t = Table.fromArrays({ x: [1, null, 3] }, { types: { x: float64() } });
    const out = mapTable(t, {
      x: { fn: (row) => row.x ?? 0, type: float64() },
    });
    expect([...out].map((r) => r.x)).toEqual([1, 0, 3]);
  });

  test('preserves bigint extraction when replacing an Int64 column', () => {
    const table = Table.fromArrays({ x: [9007199254740993n, 9007199254740995n] });
    const out = mapTable(table, {
      x: { fn: (row) => (row.x as bigint) + 2n, type: int64() },
    });

    expect(out.toRecords()).toEqual([{ x: 9007199254740995n }, { x: 9007199254740997n }]);
  });

  test('throws on a name that does not exist', () => {
    const t = Table.fromArrays({ x: [1, 2] });
    expect(() => mapTable(t, { z: { fn: () => 1 } })).toThrow(/column "z" does not exist/);
  });
});

describe('deriveTable collisions', () => {
  test('throws on a name that already exists', () => {
    const t = Table.fromArrays({ x: [1, 2] });
    expect(() => deriveTable(t, { x: { fn: (row) => (row.x as number) + 1 } })).toThrow(
      /column "x" already exists/,
    );
  });
});
