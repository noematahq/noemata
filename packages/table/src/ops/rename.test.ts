import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { renameTable } from '@noemata/table/ops/rename.ts';

describe('renameTable', () => {
  test('renames specified columns, preserves others', () => {
    const t = Table.fromArrays({ a: [1], b: [2], c: [3] });
    const out = renameTable(t, { a: 'x', c: 'z' });
    expect(out.names).toEqual(['x', 'b', 'z']);
    expect([...out]).toEqual([{ x: 1, b: 2, z: 3 }]);
  });

  test('throws on missing source name', () => {
    const t = Table.fromArrays({ a: [1] });
    expect(() => renameTable(t, { missing: 'x' })).toThrow(/no column named "missing"/);
  });

  test('throws on rename target collision', () => {
    const t = Table.fromArrays({ a: [1], b: [2] });
    expect(() => renameTable(t, { a: 'b' })).toThrow(/collision on target name "b"/);
  });

  test('rewrites per-column metadata to new keys', () => {
    const t = Table.fromArrays({ a: [1], b: [2] }).withColumnMeta({
      a: { format: 'bytes' },
    });
    const out = renameTable(t, { a: 'x' });
    expect(out.columnMeta).toEqual({ x: { format: 'bytes' } });
  });

  test('preserves Column identity across rename (wrapper moves to new name)', () => {
    const t = Table.fromArrays({ a: [1, 2] });
    const a = t.getChild('a');
    expect(renameTable(t, { a: 'b' }).getChild('b')).toBe(a);
  });
});
