import { describe, expect, test } from 'vitest';
import { columnFromArray, float64, int64, utf8 } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { deriveTable } from '@noemata/table/ops/derive.ts';

describe('deriveTable', () => {
  test('adds a callable-derived column with inferred type', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const out = deriveTable(t, { doubled: { fn: (row) => (row.x as number) * 2 } });
    expect(out.names).toEqual(['x', 'doubled']);
    expect([...out]).toEqual([
      { x: 1, doubled: 2 },
      { x: 2, doubled: 4 },
      { x: 3, doubled: 6 },
    ]);
  });

  test('callable receives the row index', () => {
    const t = Table.fromArrays({ x: ['a', 'b', 'c'] });
    const out = deriveTable(t, { idx: { fn: (_row, i) => i, type: int64() } });
    expect([...out].map((r) => r.idx)).toEqual([0n, 1n, 2n]);
  });

  test("null propagation is the caller's job", () => {
    const t = Table.fromArrays({ x: [1, null, 3] });
    const out = deriveTable(t, {
      y: {
        fn: (row) => {
          const x = row.x;
          return x == null ? null : (x as number) + 1;
        },
        type: float64(),
      },
    });
    expect([...out].map((r) => r.y)).toEqual([2, null, 4]);
  });

  test('multiple derives in declaration order', () => {
    const t = Table.fromArrays({ x: [10, 20] });
    const out = deriveTable(t, {
      a: { fn: (row) => (row.x as number) + 1 },
      b: { fn: (row) => (row.x as number) - 1 },
    });
    expect(out.names).toEqual(['x', 'a', 'b']);
    expect([...out]).toEqual([
      { x: 10, a: 11, b: 9 },
      { x: 20, a: 21, b: 19 },
    ]);
  });

  test('explicit type overrides inferred type', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const out = deriveTable(t, { y: { fn: (row) => (row.x as number) + 1, type: int64() } });
    const yField = out.fields().find((f) => f.name === 'y')!;
    expect(yField.type.typeId).toBe(int64().typeId);
  });

  test('preserves generated bigint values with inferred and explicit Int64 types', () => {
    const table = Table.fromArrays({ x: [1, 2] });
    const out = deriveTable(table, {
      inferred: { fn: (row) => BigInt(row.x as number) + 9007199254740992n },
      explicit: {
        fn: (row) => BigInt(row.x as number) + 9007199254740994n,
        type: int64(),
      },
    });

    expect(out.toRecords()).toEqual([
      { x: 1, inferred: 9007199254740993n, explicit: 9007199254740995n },
      { x: 2, inferred: 9007199254740994n, explicit: 9007199254740996n },
    ]);
  });

  test('explicit meta attaches to derived column', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const out = deriveTable(t, {
      y: {
        fn: (row) => (row.x as number) * 1024,
        type: float64(),
        meta: { format: 'bytes' },
      },
    });
    expect(out.columnMeta.y).toEqual({ format: 'bytes' });
  });

  test('pre-built Column entries splice in verbatim with their type and meta', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const labelCol = new Column(columnFromArray(['a', 'b', 'c'], utf8()), { format: 'percent' });
    const out = deriveTable(t, { label: { column: labelCol } });
    expect([...out].map((r) => r.label)).toEqual(['a', 'b', 'c']);
    expect(out.columnMeta.label).toEqual({ format: 'percent' });
  });

  test('throws on length mismatch for pre-built Column entries', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    const wrong = Column.fromArray([1, 2]);
    expect(() => deriveTable(t, { y: { column: wrong } })).toThrow(/length 2 but table has 3/);
  });

  test('callable can read any source column via the row object', () => {
    const t = Table.fromArrays({ x: [1, 2, 3], y: [10, 20, 30] });
    const out = deriveTable(t, {
      z: { fn: (row) => (row.x as number) + (row.y as number) },
    });
    expect([...out].map((r) => r.z)).toEqual([11, 22, 33]);
  });

  test('preserves source table metadata and columnMeta', () => {
    const t = Table.fromArrays({ x: [1] })
      .withMeta({ display: 'card' })
      .withColumnMeta({ x: { format: 'bytes' } });
    const out = deriveTable(t, { y: { fn: (row) => (row.x as number) + 1 } });
    expect(out.meta).toEqual({ display: 'card' });
    expect(out.columnMeta).toEqual({ x: { format: 'bytes' } });
  });
});
