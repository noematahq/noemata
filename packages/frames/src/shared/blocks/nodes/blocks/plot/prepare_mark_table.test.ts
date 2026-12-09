import { describe, expect, test } from 'vitest';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { prepareMarkTable } from './prepare_mark_table.ts';

const HOUR = 3_600_000;
const BUCKET = '_time_bucket';
const WINDOW = { start: 10 * HOUR, end: 12 * HOUR };

/**
 * An hourly-bucketed result over `WINDOW`, displaced by `shiftMs` — the shape a
 * `previous_period` query produces: rows on their own earlier window, to be
 * re-based onto the displayed one.
 */
function bucketedTable(shiftMs: number): Table {
  const effective = { start: WINDOW.start - shiftMs, end: WINDOW.end - shiftMs };
  return Table.fromArrays(
    { [BUCKET]: [effective.start, effective.start + HOUR], 'count()': [5, 6] },
    { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
  ).withTimeContext({
    window: WINDOW,
    effective,
    shiftMs,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
  });
}

/** A result that returned only the window's first bucket — the second is a gap. */
function sparseTable(): Table {
  return Table.fromArrays(
    { [BUCKET]: [WINDOW.start], 'count()': [5] },
    { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
  ).withTimeContext({
    window: WINDOW,
    effective: WINDOW,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
  });
}

describe('prepareMarkTable', () => {
  test('an unshifted mark binds the bucket column directly', () => {
    const { mark, table, timeAxis } = prepareMarkTable(bucketedTable(0), {
      barY: { x: BUCKET, y: 'count()' },
    });
    expect(mark).toEqual({ rectY: { x: BUCKET, y: 'count()', interval: HOUR } });
    expect(timeAxis).toBe(BUCKET);
    expect(table.names).toEqual([BUCKET, 'count()']);
  });

  test('a single-series bar reads an empty bucket as zero', () => {
    const { table } = prepareMarkTable(sparseTable(), { barY: { x: BUCKET, y: 'count()' } });
    expect(table.toRecords()).toEqual([
      { [BUCKET]: WINDOW.start, 'count()': 5 },
      { [BUCKET]: WINDOW.start + HOUR, 'count()': 0 },
    ]);
  });

  test('a single-series line breaks at an empty bucket', () => {
    const { table } = prepareMarkTable(sparseTable(), { lineY: { x: BUCKET, y: 'count()' } });
    expect(table.toRecords()).toEqual([
      { [BUCKET]: WINDOW.start, 'count()': 5 },
      { [BUCKET]: WINDOW.start + HOUR, 'count()': null },
    ]);
  });

  test('an authored fill overrides the mark’s own policy', () => {
    const { table } = prepareMarkTable(sparseTable(), { barY: { x: BUCKET, y: 'count()' } }, null);
    expect(table.toRecords()).toEqual([
      { [BUCKET]: WINDOW.start, 'count()': 5 },
      { [BUCKET]: WINDOW.start + HOUR, 'count()': null },
    ]);
  });

  test('a shifted mark reads a derived column re-based onto the displayed window', () => {
    const { mark, table, timeAxis } = prepareMarkTable(bucketedTable(2 * HOUR), {
      barY: { x: BUCKET, y: 'count()' },
    });
    // The retag still measures the bucket, but the mark now draws against the
    // aligned column, so the series overlays the current one.
    expect(mark).toEqual({ rectY: { x: '_ts_aligned', y: 'count()', interval: HOUR } });
    expect(timeAxis).toBe('_ts_aligned');
    // The rows keep the instants they were measured at alongside it.
    expect(Array.from(table.getChild(BUCKET).toArray())).toEqual([8 * HOUR, 9 * HOUR]);
    expect(Array.from(table.getChild('_ts_aligned').toArray())).toEqual([
      WINDOW.start,
      WINDOW.start + HOUR,
    ]);
  });

  test('a shifted heatmap moves its end-of-bucket edges by the same offset', () => {
    const source = bucketedTable(2 * HOUR).append([
      'StatusCode',
      Table.fromArrays({ StatusCode: ['200', '500'] }).getChild('StatusCode'),
    ]);
    const { mark, table } = prepareMarkTable(source, {
      cell: { x: BUCKET, y: 'StatusCode', fill: 'count()' },
    });
    expect(mark).toMatchObject({ heatmap: { x: '_ts_aligned', y: 'StatusCode' } });
    // Densify filled the (bucket × status) grid first, so each bucket's edge
    // repeats once per band.
    expect(Array.from(table.getChild('__bucket_end').toArray())).toEqual([
      WINDOW.start + HOUR,
      WINDOW.start + HOUR,
      WINDOW.start + 2 * HOUR,
      WINDOW.start + 2 * HOUR,
    ]);
  });

  test('a shifted mark that binds no time axis is left alone', () => {
    const source = bucketedTable(2 * HOUR).append([
      'ServiceName',
      Table.fromArrays({ ServiceName: ['a', 'b'] }).getChild('ServiceName'),
    ]);
    const { mark, table, timeAxis } = prepareMarkTable(source, {
      barY: { x: 'ServiceName', y: 'count()' },
    });
    expect(mark).toEqual({ barY: { x: 'ServiceName', y: 'count()' } });
    expect(timeAxis).toBe(BUCKET);
    expect(table.names).not.toContain('_ts_aligned');
  });

  test('grids and measures on the bucket when the result also carries a timestamp', () => {
    // The per-row timestamp is null on every gap-filled row, so densifying or
    // measuring a rect against it would fill nothing and anchor nowhere.
    const effective = { start: WINDOW.start, end: WINDOW.end };
    const source = Table.fromArrays(
      {
        [BUCKET]: [effective.start, effective.start + HOUR],
        _ts: [effective.start + 5, effective.start + HOUR + 9],
        svc: ['a', 'b'],
        'count()': [5, 6],
      },
      {
        types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND), _ts: timestamp(TimeUnit.MILLISECOND) },
      },
    ).withTimeContext({
      window: WINDOW,
      effective,
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
      timestampColumn: '_ts',
    });

    const { mark, table, timeAxis } = prepareMarkTable(source, {
      barY: { x: BUCKET, y: 'count()', fill: 'svc' },
    });
    expect(timeAxis).toBe(BUCKET);
    expect(mark).toEqual({ rectY: { x: BUCKET, y: 'count()', fill: 'svc', interval: HOUR } });
    // Densify completed the (bucket × series) grid, and the gap rows carry no
    // instant rather than the epoch.
    expect(table.toRecords()).toEqual([
      { [BUCKET]: effective.start, _ts: effective.start + 5, svc: 'a', 'count()': 5 },
      { [BUCKET]: effective.start, _ts: null, svc: 'b', 'count()': 0 },
      { [BUCKET]: effective.start + HOUR, _ts: null, svc: 'a', 'count()': 0 },
      { [BUCKET]: effective.start + HOUR, _ts: effective.start + HOUR + 9, svc: 'b', 'count()': 6 },
    ]);
  });

  test('a table with no time context passes straight through', () => {
    const source = Table.fromArrays({ ServiceName: ['a'], 'count()': [5] });
    const { mark, table, timeAxis } = prepareMarkTable(source, {
      barY: { x: 'ServiceName', y: 'count()' },
    });
    expect(mark).toEqual({ barY: { x: 'ServiceName', y: 'count()' } });
    expect(timeAxis).toBeUndefined();
    expect(table).toBe(source);
  });
});
