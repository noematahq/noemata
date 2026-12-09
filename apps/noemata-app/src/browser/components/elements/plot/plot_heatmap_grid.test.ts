import { describe, expect, test } from 'vitest';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import type { ElementMark } from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import { Table } from '@noemata/table/table.ts';
import { extractHeatmapGrid, type HeatmapColumn } from './plot_heatmap_grid.ts';

function makeMark(mark: ElementMark, columns: Record<string, unknown[]> = {}): MarkWithDataTable {
  return { mark, table: Table.fromArrays(columns) };
}

/** Columns as plain objects, so `.toEqual` diffs read as the grid itself. */
function serialize(columns: HeatmapColumn[] | null) {
  return columns?.map((column) => ({
    x: column.x,
    end: column.end,
    cells: Object.fromEntries(column.cells),
  }));
}

describe('extractHeatmapGrid', () => {
  test('a heatmap over time yields one column per bucket, keyed by band', () => {
    const grid = extractHeatmapGrid([
      makeMark({ heatmap: { x: 'ts', y: 'Bucket', fill: 'Requests' } } as ElementMark, {
        ts: [2000, 1000, 2000, 1000],
        __bucket_end: [3000, 2000, 3000, 2000],
        Bucket: [10, 10, 100, 100],
        Requests: [4, 2, null, 7],
      }),
    ]);
    expect(serialize(grid)).toEqual([
      { x: 1000, end: 2000, cells: { 10: 2, 100: 7 } },
      { x: 2000, end: 3000, cells: { 10: 4, 100: null } },
    ]);
  });

  test('a band-x cell has no bucket end and keeps its band values', () => {
    const grid = extractHeatmapGrid([
      makeMark({ cell: { x: 'Day', y: 'Hour', fill: 'Runs' } } as ElementMark, {
        Day: ['mon', 'tue'],
        Hour: ['09', '09'],
        Runs: [1, 2],
      }),
    ]);
    expect(serialize(grid)).toEqual([
      { x: 'mon', end: null, cells: { '09': 1 } },
      { x: 'tue', end: null, cells: { '09': 2 } },
    ]);
  });

  test('dates normalize to unix ms so the scale can project them', () => {
    const grid = extractHeatmapGrid([
      makeMark({ heatmap: { x: 'ts', y: 'b', fill: 'v' } } as ElementMark, {
        ts: [new Date('2026-07-31T00:00:00Z')],
        b: [1],
        v: [3],
      }),
    ]);
    expect(grid?.[0].x).toBe(Date.parse('2026-07-31T00:00:00Z'));
  });

  test('non-heatmap marks contribute nothing', () => {
    const grid = extractHeatmapGrid([
      makeMark({ line: { x: 'ts', y: 'v' } } as ElementMark, { ts: [1], v: [2] }),
    ]);
    expect(grid).toBeNull();
  });

  test('a heatmap with no rows is no grid', () => {
    const grid = extractHeatmapGrid([
      makeMark({ heatmap: { x: 'ts', y: 'b', fill: 'v' } } as ElementMark, {
        ts: [],
        b: [],
        v: [],
      }),
    ]);
    expect(grid).toBeNull();
  });
});
