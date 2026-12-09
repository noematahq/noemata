import { describe, expect, it } from 'vitest';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import { type TimeContext } from '@noemata/table/time_context.ts';
import { timeAxisColumnOf } from '../../../../time/time_context.ts';
import { rewriteOverTimeMark } from './plot_over_time.ts';

const HOUR = 3_600_000;
const BUCKET = '_time_bucket';

/** A bucketed context over `[start, end)`, with `column` as its axis. */
function bucketed(interval: TimeInterval, start = 0, end = 4 * HOUR): TimeContext {
  return {
    window: { start, end },
    effective: { start, end },
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval },
  };
}

describe('rewriteOverTimeMark', () => {
  it('rewrites a bar over the time axis to a bucket-wide rectY', () => {
    const table = Table.fromArrays({
      [BUCKET]: [new Date(0), new Date(HOUR)],
      'count()': [5, 6],
    }).withTimeContext(bucketed({ value: 1, unit: 'hours' }));
    const { mark } = rewriteOverTimeMark(table, { barY: { x: BUCKET, y: 'count()' } }, BUCKET);
    expect(mark).toEqual({ rectY: { x: BUCKET, y: 'count()', interval: HOUR } });
  });

  it('rewrites an x-oriented bar over time to a rectX', () => {
    const table = Table.fromArrays({
      [BUCKET]: [new Date(0), new Date(HOUR)],
      'count()': [5, 6],
    }).withTimeContext(bucketed({ value: 1, unit: 'hours' }));
    const { mark } = rewriteOverTimeMark(table, { barX: { y: BUCKET, x: 'count()' } }, BUCKET);
    expect(mark).toEqual({ rectX: { y: BUCKET, x: 'count()', interval: HOUR } });
  });

  it('leaves a ranked categorical bar alone (not the time axis)', () => {
    const table = Table.fromArrays({
      [BUCKET]: [new Date(0)],
      ServiceName: ['a'],
      'count()': [5],
    }).withTimeContext(bucketed({ value: 1, unit: 'hours' }));
    const { mark } = rewriteOverTimeMark(
      table,
      { barY: { x: 'ServiceName', y: 'count()' } },
      BUCKET,
    );
    expect(mark).toEqual({ barY: { x: 'ServiceName', y: 'count()' } });
  });

  it('passes through when the query is not bucketed', () => {
    const table = Table.fromArrays({ _ts: [new Date(0)], 'count()': [5] }).withTimeContext({
      window: { start: 0, end: HOUR },
      effective: { start: 0, end: HOUR },
      shiftMs: 0,
      timezone: 'UTC',
      timestampColumn: '_ts',
    });
    const { mark } = rewriteOverTimeMark(table, { barY: { x: '_ts', y: 'count()' } }, '_ts');
    expect(mark).toEqual({ barY: { x: '_ts', y: 'count()' } });
  });

  it('retags a zero-row bucketed table — the context says it is bucketed, not the rows', () => {
    const table = Table.fromArrays({ [BUCKET]: [new Date(0)], 'count()': [5] })
      .slice(0, 0)
      .withTimeContext(bucketed({ value: 1, unit: 'hours' }));
    const { mark } = rewriteOverTimeMark(table, { barY: { x: BUCKET, y: 'count()' } }, BUCKET);
    expect(mark).toEqual({ rectY: { x: BUCKET, y: 'count()', interval: HOUR } });
  });

  it('rewrites a cell over time to a heatmap with an end-of-bucket column', () => {
    const table = Table.fromArrays({
      [BUCKET]: [new Date(0), new Date(HOUR)],
      StatusCode: ['200', '500'],
      'count()': [5, 6],
    }).withTimeContext(bucketed({ value: 1, unit: 'hours' }));
    const { mark, table: out } = rewriteOverTimeMark(
      table,
      { cell: { x: BUCKET, y: 'StatusCode', fill: 'count()' } },
      BUCKET,
    );
    expect(mark).toEqual({
      heatmap: { x: BUCKET, y: 'StatusCode', fill: 'count()', interval: HOUR },
    });
    expect(Array.from(out.getChild('__bucket_end').toArray())).toEqual([HOUR, 2 * HOUR]);
  });

  it('draws a week bucket between explicit edges, on the ISO-Monday grid', () => {
    // Plot's numeric `interval` floors to epoch multiples, and the epoch fell on
    // a Thursday — a week-wide bar sized that way lands three days off the grid
    // the query bucketed on, so the width is carried as edges instead.
    const monday = Date.UTC(2026, 0, 5);
    const next = Date.UTC(2026, 0, 12);
    const table = Table.fromArrays(
      { [BUCKET]: [monday, next], 'count()': [5, 6] },
      { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
    ).withTimeContext(bucketed({ value: 1, unit: 'weeks' }, monday, Date.UTC(2026, 0, 19)));
    const { mark, table: out } = rewriteOverTimeMark(
      table,
      { barY: { x: BUCKET, y: 'count()' } },
      BUCKET,
    );
    expect(mark).toEqual({ rectY: { x1: BUCKET, x2: '__bucket_end', y: 'count()' } });
    expect(Array.from(out.getChild('__bucket_end').toArray())).toEqual([
      next,
      Date.UTC(2026, 0, 19),
    ]);
  });

  it('sizes a day bucket with the numeric interval Plot floors the same way', () => {
    const day = Date.UTC(2026, 0, 5);
    const table = Table.fromArrays(
      { [BUCKET]: [day], 'count()': [5] },
      { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) } },
    ).withTimeContext(bucketed({ value: 1, unit: 'days' }, day, day + 2 * 24 * HOUR));
    const { mark, table: out } = rewriteOverTimeMark(
      table,
      { barY: { x: BUCKET, y: 'count()' } },
      BUCKET,
    );
    expect(mark).toEqual({ rectY: { x: BUCKET, y: 'count()', interval: 24 * HOUR } });
    expect(out.hasColumn('__bucket_end')).toBe(false);
  });

  it('binds the bucket even when the result also carries a per-row timestamp', () => {
    // A gap-filled row has no `_ts` at all, so a rect anchored there would have
    // no start; the bucket is what the grid and the width are measured from.
    const table = Table.fromArrays(
      { [BUCKET]: [0, HOUR], _ts: [10, null], 'count()': [5, 0] },
      {
        types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND), _ts: timestamp(TimeUnit.MILLISECOND) },
      },
    ).withTimeContext({
      ...bucketed({ value: 1, unit: 'hours' }),
      timestampColumn: '_ts',
    });
    expect(timeAxisColumnOf(table)).toBe(BUCKET);
    const { mark } = rewriteOverTimeMark(
      table,
      { barY: { x: timeAxisColumnOf(table), y: 'count()' } },
      timeAxisColumnOf(table),
    );
    expect(mark).toEqual({ rectY: { x: BUCKET, y: 'count()', interval: HOUR } });
  });

  it('ends a month bucket where the next month starts, not one fixed width later', () => {
    const jan = Date.UTC(2026, 0, 1);
    const feb = Date.UTC(2026, 1, 1);
    const table = Table.fromArrays({
      [BUCKET]: [new Date(jan), new Date(feb)],
      StatusCode: ['200', '500'],
      'count()': [5, 6],
    }).withTimeContext(bucketed({ value: 1, unit: 'months' }, jan, Date.UTC(2026, 2, 1)));
    const { mark, table: out } = rewriteOverTimeMark(
      table,
      { cell: { x: BUCKET, y: 'StatusCode', fill: 'count()' } },
      BUCKET,
    );
    // Plot's `interval` takes a number, so it keeps the 30-day approximation;
    // the edges the heatmap draws between are calendar-exact.
    expect(mark).toEqual({
      heatmap: {
        x: BUCKET,
        y: 'StatusCode',
        fill: 'count()',
        interval: 30 * 24 * 3_600_000,
      },
    });
    expect(Array.from(out.getChild('__bucket_end').toArray())).toEqual([feb, Date.UTC(2026, 2, 1)]);
  });
});
