import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { dedupeTable } from '@noemata/table/ops/dedupe.ts';

describe('dedupeTable', () => {
  test('removes duplicate rows by full row signature when no keys given', () => {
    const t = Table.fromArrays({ x: [1, 1, 2, 2, 3], y: ['a', 'a', 'b', 'b', 'c'] });
    expect([...dedupeTable(t)]).toEqual([
      { x: 1, y: 'a' },
      { x: 2, y: 'b' },
      { x: 3, y: 'c' },
    ]);
  });

  test('respects a subset of keys, keeps first occurrence', () => {
    const t = Table.fromArrays({ group: ['a', 'a', 'b', 'b'], value: [1, 2, 3, 4] });
    expect([...dedupeTable(t, ['group'])]).toEqual([
      { group: 'a', value: 1 },
      { group: 'b', value: 3 },
    ]);
  });

  test('collapses nulls in key columns into a single group', () => {
    const t = Table.fromArrays({ k: [1, null, null, 2] });
    expect([...dedupeTable(t, ['k'])]).toEqual([{ k: 1 }, { k: null }, { k: 2 }]);
  });

  test('keeps each non-finite number in its own group', () => {
    // Serializing the key tuple to JSON mapped every non-finite to
    // `null`, which collapsed all four of these into one row.
    const t = Table.fromArrays({ k: [NaN, Infinity, -Infinity, 1, NaN] });
    expect([...dedupeTable(t, ['k'])]).toEqual([
      { k: NaN },
      { k: Infinity },
      { k: -Infinity },
      { k: 1 },
    ]);
  });

  test('never reads a cell of a multi-column key as a cell boundary', () => {
    // Two tuples that concatenate to the same characters unless each
    // cell records its own length.
    const t = Table.fromArrays({ a: ['x', 'x:y'], b: ['y', ''] });
    expect([...dedupeTable(t, ['a', 'b'])]).toEqual([
      { a: 'x', b: 'y' },
      { a: 'x:y', b: '' },
    ]);
  });

  test('separates equal-looking cells of different kinds', () => {
    // `1` and `'1'` share a key only if the kind is dropped; the same
    // for a number and the string of a date's epoch.
    const t = Table.fromArrays({ n: [1, 2, 1], s: ['1', '1', '1'] });
    expect([...dedupeTable(t, ['n', 's'])]).toEqual([
      { n: 1, s: '1' },
      { n: 2, s: '1' },
    ]);
  });

  test('returns the same instance when no duplicates exist', () => {
    const t = Table.fromArrays({ x: [1, 2, 3] });
    expect(dedupeTable(t)).toBe(t);
  });

  test('throws on unknown key', () => {
    const t = Table.fromArrays({ x: [1] });
    expect(() => dedupeTable(t, ['missing'])).toThrow(/no column named "missing"/);
  });
});
