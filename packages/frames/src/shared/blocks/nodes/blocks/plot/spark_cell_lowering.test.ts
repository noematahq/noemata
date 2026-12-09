import { describe, expect, test } from 'vitest';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { Table } from '@noemata/table/table.ts';
import { Column } from '@noemata/table/column.ts';
import { nestTable } from '@noemata/table/ops/nest.ts';
import { lowerPlotMark } from './lower_plot_mark.ts';
import { prepareMarkTable } from './prepare_mark_table.ts';
import { markScaleInfo, lowerPlotScales } from './lower_plot_scales.ts';

/**
 * The spark-cell lowering path: a bar/cell mark over a nested sub-table
 * (an `@expr/nest`'d timeseries result) must ride the over-time rewrite —
 * bucket-wide rects on a utc scale — exactly like a view-table timeseries.
 * The rewrite keys on the time context `nest` folds into the sub-table's
 * sidecar, so a cell with no rows is still known to be bucketed.
 */
const BUCKET = '_time_bucket';
const WINDOW = { start: 0, end: 10_000 };

/** The context a per-second bucketed result carries. */
const BUCKETED: TimeContext = {
  window: WINDOW,
  effective: WINDOW,
  shiftMs: 0,
  timezone: 'UTC',
  buckets: { column: BUCKET, interval: { value: 1, unit: 'seconds' } },
};

function nested(): Table {
  const flat = Table.fromArrays({
    Sid: ['a', 'a', 'b'],
    [BUCKET]: [new Date(1000), new Date(2000), new Date(1000)],
    Events: [1, 2, 3],
  }).withTimeContext(BUCKETED);
  return nestTable(flat, ['Sid'], 'series');
}

function nestedSubTable(): Table {
  return nested().toRecords()[0].series as Table;
}

/**
 * The sub-table a row with no matching group lifts to — the shape a table
 * `defer` produces for every row it has no series for (a service with no
 * requests, or any row on a page whose defer has not resolved yet). Read
 * through the nested column's own decode, so it carries exactly the sidecar a
 * rendered cell would: same columns, same types, zero rows.
 */
function emptySubTable(): Table {
  const outer = nested();
  const unmatched = Table.fromColumns([
    ['Sid', Column.fromArray(['missing'])],
    ['series', Column.fromArray([null], outer.getChild('series').type)],
  ]).withColumnMeta({ series: outer.columnMeta.series });
  return unmatched.toRecords()[0].series as Table;
}

/** Lower the authored spark mark against one cell's sub-table. */
function lowerSpark(sub: Table): { mark: string; x: unknown } {
  const { marks } = lowerPlotMark('bar_y', { y: 'Events' } as never, BUCKETED);
  const { mark, table, timeAxis } = prepareMarkTable(sub, marks[0]);
  const scales = lowerPlotScales([markScaleInfo('bar_y', mark, table, timeAxis)]);
  return { mark: Object.keys(mark)[0], x: scales.x };
}

describe('spark-cell mark lowering over a nested sub-table', () => {
  test('bar_y with no x defaults to the bucket: bucket-wide rectY on a window-pinned utc scale', () => {
    // The authored spark shape omits `x` — the domain channel defaults to the
    // sub-table's own time axis, and its window pins the scale, so a sparse
    // spark stays aligned with its siblings instead of stretching.
    expect(lowerSpark(nestedSubTable())).toEqual({
      mark: 'rectY',
      x: { type: 'utc', domain: [0, 10_000] },
    });
  });

  test('an authored domain wins over the window pin', () => {
    const sub = nestedSubTable();
    const { marks } = lowerPlotMark('bar_y', { x: BUCKET, y: 'Events' } as never, BUCKETED);
    const { mark, table, timeAxis } = prepareMarkTable(sub, marks[0]);
    const info = markScaleInfo('bar_y', mark, table, timeAxis);
    expect(lowerPlotScales([info], { x: { domain: [1, 2] } }).x?.domain).toEqual([1, 2]);
  });

  test('a zero-row sub-table retags exactly like a populated one', () => {
    // Paging a table re-runs its `defer`: rows the new page has no series for
    // (yet, or ever) lift to a zero-row sub-table that still carries the full
    // schema and the query's time context. The retag reads the context, not the
    // rows, so the mark and its scale stay in step — Plot would otherwise throw
    // `scale incompatible with channel: utc !== band` mid-page-change.
    expect([lowerSpark(nestedSubTable()), lowerSpark(emptySubTable())]).toEqual([
      { mark: 'rectY', x: { type: 'utc', domain: [0, 10_000] } },
      { mark: 'rectY', x: { type: 'utc', domain: [0, 10_000] } },
    ]);
  });

  test('cell with no x rewrites to a bucket-wide heatmap on the time axis', () => {
    const { marks } = lowerPlotMark('cell', { color: 'Events' } as never, BUCKETED);
    const results = marks.map((lowered) => {
      const { mark } = prepareMarkTable(nestedSubTable(), lowered);
      return Object.keys(mark)[0];
    });
    expect(results).toEqual(['heatmap']);
  });

  test('a zero-row cell is the same heatmap — the shipped errors strip', () => {
    // The OTel service inventory's per-service error strip: a `cell` with no
    // `y`, fed by a deferred nested timeseries. A row whose series never
    // resolved has to draw the same mark as its neighbours, or Plot rejects the
    // pair when one cell says `band` and the scale says `utc`.
    const { marks } = lowerPlotMark('cell', { color: 'Events' } as never, BUCKETED);
    const shapes = [nestedSubTable(), emptySubTable()].map((sub) => {
      const { mark, table, timeAxis } = prepareMarkTable(sub, marks[0]);
      const scales = lowerPlotScales([markScaleInfo('cell', mark, table, timeAxis)]);
      return { mark: Object.keys(mark)[0], x: scales.x };
    });
    expect(shapes).toEqual([
      { mark: 'heatmap', x: { type: 'utc', gap: 0.15, domain: [0, 10_000] } },
      { mark: 'heatmap', x: { type: 'utc', gap: 0.15, domain: [0, 10_000] } },
    ]);
  });
});
