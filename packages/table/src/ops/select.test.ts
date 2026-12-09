import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { selectTable } from '@noemata/table/ops/select.ts';

describe('selectTable', () => {
  test('projects to the named columns in order', () => {
    const t = Table.fromArrays({ a: [1, 2], b: ['x', 'y'], c: [true, false] });
    const out = selectTable(t, ['c', 'a']);
    expect(out.names).toEqual(['c', 'a']);
    expect([...out]).toEqual([
      { c: true, a: 1 },
      { c: false, a: 2 },
    ]);
  });

  test('throws on missing column', () => {
    const t = Table.fromArrays({ a: [1] });
    expect(() => selectTable(t, ['missing'])).toThrow(/no column named "missing"/);
  });

  test('propagates per-column metadata for surviving columns', () => {
    const t = Table.fromArrays({ a: [1], b: [2] }).withColumnMeta({
      a: { format: 'bytes' },
      b: { format: 'duration' },
    });
    const out = selectTable(t, ['a']);
    expect(out.columnMeta).toEqual({ a: { format: 'bytes' } });
  });

  test('preserves Column identity for surviving columns', () => {
    const t = Table.fromArrays({ a: [1, 2], b: ['x', 'y'] });
    const a = t.getChild('a');
    expect(selectTable(t, ['b', 'a']).getChild('a')).toBe(a);
  });
});
