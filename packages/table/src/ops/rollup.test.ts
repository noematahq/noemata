import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import * as aggs from '@noemata/table/ops/aggregators.ts';
import { groupbyTable } from '@noemata/table/ops/groupby.ts';
import { rollupTable } from '@noemata/table/ops/rollup.ts';

describe('rollupTable', () => {
  test('sum / count per group', () => {
    const t = Table.fromArrays({ g: ['a', 'a', 'b', 'b'], v: [1, 2, 10, 20] });
    const out = rollupTable(groupbyTable(t, ['g']), {
      total: { column: 'v', aggregator: aggs.sum },
      n: { column: 'v', aggregator: aggs.count },
    });
    expect([...out]).toEqual([
      { g: 'a', total: 3, n: 2n },
      { g: 'b', total: 30, n: 2n },
    ]);
  });

  test('mean ignores nulls; returns null for an all-null group', () => {
    const t = Table.fromArrays({ g: ['a', 'a', 'b', 'b'], v: [10, 20, null, null] });
    const out = rollupTable(groupbyTable(t, ['g']), {
      avg: { column: 'v', aggregator: aggs.mean },
    });
    expect([...out]).toEqual([
      { g: 'a', avg: 15 },
      { g: 'b', avg: null },
    ]);
  });

  test('min / max', () => {
    const t = Table.fromArrays({ g: ['a', 'a', 'a'], v: [3, 1, 2] });
    const out = rollupTable(groupbyTable(t, ['g']), {
      lo: { column: 'v', aggregator: aggs.min },
      hi: { column: 'v', aggregator: aggs.max },
    });
    expect([...out]).toEqual([{ g: 'a', lo: 1, hi: 3 }]);
  });

  test('first / last respect null-skip', () => {
    const t = Table.fromArrays({ g: ['a', 'a', 'a', 'a'], v: [null, 10, null, 20] });
    const out = rollupTable(groupbyTable(t, ['g']), {
      f: { column: 'v', aggregator: aggs.first() },
      l: { column: 'v', aggregator: aggs.last() },
    });
    expect([...out]).toEqual([{ g: 'a', f: 10, l: 20 }]);
  });

  test('any / all on booleans', () => {
    const t = Table.fromArrays({
      g: ['a', 'a', 'b', 'b'],
      v: [true, false, true, true],
    });
    const out = rollupTable(groupbyTable(t, ['g']), {
      anyTrue: { column: 'v', aggregator: aggs.any },
      allTrue: { column: 'v', aggregator: aggs.all },
    });
    expect([...out]).toEqual([
      { g: 'a', anyTrue: true, allTrue: false },
      { g: 'b', anyTrue: true, allTrue: true },
    ]);
  });

  test('countIf counts truthy cells', () => {
    const t = Table.fromArrays({
      g: ['a', 'a', 'a', 'b'],
      flag: [true, false, true, true],
    });
    const out = rollupTable(groupbyTable(t, ['g']), {
      hits: { column: 'flag', aggregator: aggs.countIf },
    });
    expect([...out]).toEqual([
      { g: 'a', hits: 2n },
      { g: 'b', hits: 1n },
    ]);
  });

  test('throws on unknown source column', () => {
    const t = Table.fromArrays({ g: ['a'] });
    expect(() =>
      rollupTable(groupbyTable(t, ['g']), {
        bad: { column: 'missing', aggregator: aggs.sum },
      }),
    ).toThrow(/no column named "missing"/);
  });

  test('preserves the source table provenance', () => {
    const source = { database: { query: { executed: 'q' } } };
    const t = Table.fromArrays({ g: ['a', 'a'], v: [1, 2] }).withSource(source);
    const out = rollupTable(groupbyTable(t, ['g']), {
      total: { column: 'v', aggregator: aggs.sum },
    });
    expect(out.source).toEqual(source);
  });
});
