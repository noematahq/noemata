import { describe, expect, test } from 'vitest';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import type { ElementMark } from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import { Table } from '@noemata/table/table.ts';
import { effectiveSelection, filterMarksToSelection } from './plot_series_filter.ts';

function makeMark(mark: ElementMark, columns: Record<string, unknown[]> = {}): MarkWithDataTable {
  return { mark, table: Table.fromArrays(columns) };
}

/** Per-mark values of `column` (falling back to `v`), so `.toEqual` shows what survives. */
function serializeMarks(marks: MarkWithDataTable[], column: string): unknown[][] {
  return marks.map(({ table }) => [...table.getChild(table.hasColumn(column) ? column : 'v')]);
}

describe('effectiveSelection', () => {
  const domain = ['web', 'api', 'db'];

  test('null (all selected) passes through', () => {
    expect(effectiveSelection(null, domain)).toBeNull();
  });

  test('a genuine subset is returned as-is', () => {
    expect([...effectiveSelection(new Set(['api']), domain)!]).toEqual(['api']);
  });

  test('the whole domain collapses back to "all" (null)', () => {
    expect(effectiveSelection(new Set(['web', 'api', 'db']), domain)).toBeNull();
  });

  test('stale labels are dropped, and an all-stale selection collapses to "all"', () => {
    // `cache`/`old` are gone from the domain (e.g. after a data refresh).
    expect([...effectiveSelection(new Set(['api', 'cache']), domain)!]).toEqual(['api']);
    expect(effectiveSelection(new Set(['cache', 'old']), domain)).toBeNull();
  });

  test('a stale label cannot inflate the count to "full"', () => {
    // {web, db, cache}: 3 entries, but `cache` is stale → real coverage is 2/3,
    // so it must stay a subset, not collapse to all.
    expect([...effectiveSelection(new Set(['web', 'db', 'cache']), domain)!].sort()).toEqual([
      'db',
      'web',
    ]);
  });
});

describe('filterMarksToSelection', () => {
  test('keeps only rows whose series is selected', () => {
    const marks = filterMarksToSelection(
      [
        makeMark({ line: { x: 'ts', y: 'v', stroke: 'service' } } as ElementMark, {
          ts: [1, 1, 1],
          v: [10, 20, 30],
          service: ['api', 'web', 'db'],
        }),
      ],
      new Set(['api', 'db']),
    );
    expect(serializeMarks(marks, 'service')).toEqual([['api', 'db']]);
  });

  test('drops a mark left with no rows, passes literal-coloured marks through', () => {
    const marks = filterMarksToSelection(
      [
        makeMark({ line: { x: 'ts', y: 'v', stroke: 'service' } } as ElementMark, {
          ts: [1, 1],
          v: [10, 20],
          service: ['api', 'web'],
        }),
        makeMark({ line: { x: 'ts', y: 'v', stroke: { literal: 'tomato' } } } as ElementMark, {
          ts: [1],
          v: [99],
        }),
      ],
      new Set(['db']),
    );
    // The categorical mark loses every row and is dropped; the literal mark stays.
    expect(serializeMarks(marks, 'service')).toEqual([[99]]);
  });
});
