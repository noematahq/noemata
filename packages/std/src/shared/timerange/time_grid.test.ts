import { describe, expect, test } from 'vitest';
import {
  ceilToGrid,
  dividesDay,
  epochGridWidthMs,
  floorToGrid,
  gridBoundaries,
  nextGridBoundary,
} from './time_grid.ts';
import { UnsupportedTimezoneError } from './timerange_errors.ts';
import type { TimeInterval, TimeUnit } from './timerange_types.ts';

const at = (iso: string): number => Date.parse(iso);
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * `[count, unit, t, toStartOfInterval(t, INTERVAL count unit, 'UTC')]`, captured
 * from ClickHouse 26.8. `time_grid_alignment.integration.test.ts` checks the
 * same rules against a running ClickHouse.
 */
const CLICKHOUSE_FLOORS: [number, TimeUnit, string, string][] = [
  [7, 'milliseconds', '2035-08-27T02:59:04.514Z', '2035-08-27T02:59:04.513Z'],
  [7, 'milliseconds', '2036-05-05T22:52:44.030Z', '2036-05-05T22:52:44.026Z'],
  [250, 'milliseconds', '2023-08-11T23:12:49.130Z', '2023-08-11T23:12:49.000Z'],
  [250, 'milliseconds', '2019-10-19T15:43:42.475Z', '2019-10-19T15:43:42.250Z'],
  [7, 'seconds', '2019-10-03T12:36:02.608Z', '2019-10-03T12:36:00.000Z'],
  [7, 'seconds', '2045-09-07T10:35:49.904Z', '2045-09-07T10:35:43.000Z'],
  [45, 'seconds', '2044-07-31T14:37:59.608Z', '2044-07-31T14:37:30.000Z'],
  [45, 'seconds', '2031-03-13T19:25:18.442Z', '2031-03-13T19:24:45.000Z'],
  [90, 'seconds', '2030-03-23T15:23:47.091Z', '2030-03-23T15:22:30.000Z'],
  [90, 'seconds', '2012-04-30T06:07:06.007Z', '2012-04-30T06:06:00.000Z'],
  [7, 'minutes', '2046-09-02T04:47:00.329Z', '2046-09-02T04:46:00.000Z'],
  [7, 'minutes', '2017-10-03T02:04:17.238Z', '2017-10-03T02:02:00.000Z'],
  [45, 'minutes', '2020-09-21T15:23:20.295Z', '2020-09-21T15:00:00.000Z'],
  [45, 'minutes', '2032-09-11T13:09:17.740Z', '2032-09-11T12:45:00.000Z'],
  [90, 'minutes', '2018-03-11T20:02:00.784Z', '2018-03-11T19:30:00.000Z'],
  [90, 'minutes', '2040-11-04T02:46:11.607Z', '2040-11-04T01:30:00.000Z'],
  [5, 'hours', '2035-12-27T05:47:41.319Z', '2035-12-27T05:00:00.000Z'],
  [5, 'hours', '2011-04-21T09:57:22.547Z', '2011-04-21T05:00:00.000Z'],
  [6, 'hours', '2036-02-17T16:34:28.059Z', '2036-02-17T12:00:00.000Z'],
  [6, 'hours', '2041-04-07T23:26:59.023Z', '2041-04-07T18:00:00.000Z'],
  [7, 'hours', '2016-01-14T15:35:24.684Z', '2016-01-14T14:00:00.000Z'],
  [7, 'hours', '2008-03-29T17:07:24.035Z', '2008-03-29T14:00:00.000Z'],
  [36, 'hours', '2004-10-29T02:08:41.914Z', '2004-10-29T00:00:00.000Z'],
  [36, 'hours', '2027-11-24T23:53:59.324Z', '2027-11-24T00:00:00.000Z'],
  [48, 'hours', '2013-04-09T04:22:33.519Z', '2013-04-09T00:00:00.000Z'],
  [48, 'hours', '2032-06-05T19:40:44.685Z', '2032-06-05T00:00:00.000Z'],
  [2, 'days', '2033-04-11T09:23:15.146Z', '2033-04-10T00:00:00.000Z'],
  [2, 'days', '2014-03-12T12:44:10.709Z', '2014-03-11T00:00:00.000Z'],
  [3, 'days', '2012-11-18T22:17:30.261Z', '2012-11-16T00:00:00.000Z'],
  [3, 'days', '2011-03-24T21:07:42.635Z', '2011-03-24T00:00:00.000Z'],
  [7, 'days', '2040-12-31T17:36:08.444Z', '2040-12-27T00:00:00.000Z'],
  [7, 'days', '2010-06-09T16:55:48.874Z', '2010-06-03T00:00:00.000Z'],
  [1, 'weeks', '2026-11-14T05:21:40.758Z', '2026-11-09T00:00:00.000Z'],
  [1, 'weeks', '2046-07-05T18:55:49.693Z', '2046-07-02T00:00:00.000Z'],
  [2, 'weeks', '2046-06-30T09:23:36.772Z', '2046-06-25T00:00:00.000Z'],
  [2, 'weeks', '2015-08-09T16:51:42.169Z', '2015-08-03T00:00:00.000Z'],
  [3, 'weeks', '2042-04-29T04:12:39.608Z', '2042-04-14T00:00:00.000Z'],
  [3, 'weeks', '2036-05-12T02:54:30.142Z', '2036-05-12T00:00:00.000Z'],
  [3, 'months', '2036-06-09T21:16:38.801Z', '2036-04-01T00:00:00.000Z'],
  [3, 'months', '2023-03-21T21:11:27.592Z', '2023-01-01T00:00:00.000Z'],
  [5, 'months', '2017-02-24T20:42:00.012Z', '2017-02-01T00:00:00.000Z'],
  [5, 'months', '2024-12-17T20:46:54.512Z', '2024-08-01T00:00:00.000Z'],
  [7, 'months', '2027-09-14T00:26:09.795Z', '2027-03-01T00:00:00.000Z'],
  [7, 'months', '2015-11-17T00:50:41.455Z', '2015-07-01T00:00:00.000Z'],
  [1, 'years', '2029-06-13T13:07:07.245Z', '2029-01-01T00:00:00.000Z'],
  [1, 'years', '2024-03-23T20:25:07.033Z', '2024-01-01T00:00:00.000Z'],
  [3, 'years', '2036-03-12T17:54:12.742Z', '2034-01-01T00:00:00.000Z'],
  [3, 'years', '2010-11-17T09:48:18.284Z', '2010-01-01T00:00:00.000Z'],
  [7, 'years', '2007-10-27T17:49:00.397Z', '2002-01-01T00:00:00.000Z'],
  [7, 'years', '2010-03-23T19:25:06.630Z', '2009-01-01T00:00:00.000Z'],
];

describe('floorToGrid', () => {
  test('matches ClickHouse toStartOfInterval', () => {
    const floors = CLICKHOUSE_FLOORS.map(([value, unit, t]) => [
      value,
      unit,
      t,
      iso(floorToGrid(at(t), { value, unit }, 'UTC')),
    ]);
    expect(floors).toEqual(CLICKHOUSE_FLOORS);
  });

  test('rejects a timezone other than UTC', () => {
    expect(() => floorToGrid(0, { value: 1, unit: 'hours' }, 'Europe/Amsterdam' as 'UTC')).toThrow(
      UnsupportedTimezoneError,
    );
  });

  test('rejects a count that is not a positive integer', () => {
    expect(() => floorToGrid(0, { value: 1.5, unit: 'hours' }, 'UTC')).toThrow('positive integer');
  });
});

describe('ceilToGrid', () => {
  const hour: TimeInterval = { value: 1, unit: 'hours' };

  test('keeps a bucket start and moves any other instant to the next start', () => {
    expect([
      iso(ceilToGrid(at('2026-09-26T10:00:00Z'), hour, 'UTC')),
      iso(ceilToGrid(at('2026-09-26T10:00:00.001Z'), hour, 'UTC')),
    ]).toEqual(['2026-09-26T10:00:00.000Z', '2026-09-26T11:00:00.000Z']);
  });
});

describe('nextGridBoundary', () => {
  test.each([
    [
      'a day-end hour bucket ends at midnight',
      5,
      'hours',
      '2026-09-26T21:00:00Z',
      '2026-09-27T00:00:00.000Z',
    ],
    [
      'a count above 24 hours ends at midnight',
      36,
      'hours',
      '2026-09-26T10:00:00Z',
      '2026-09-27T00:00:00.000Z',
    ],
    [
      'a month bucket ends on the first of the month',
      1,
      'months',
      '2026-02-10T00:00:00Z',
      '2026-03-01T00:00:00.000Z',
    ],
    [
      'a 5-month bucket crosses a year',
      5,
      'months',
      '2026-09-10T00:00:00Z',
      '2027-02-01T00:00:00.000Z',
    ],
    [
      'a 2-week bucket ends on a Monday',
      2,
      'weeks',
      '2026-09-26T00:00:00Z',
      '2026-09-28T00:00:00.000Z',
    ],
    [
      'a 7-year bucket ends on a multiple of 7',
      7,
      'years',
      '2026-09-26T00:00:00Z',
      '2030-01-01T00:00:00.000Z',
    ],
  ] as const)('%s', (_, value, unit, t, expected) => {
    expect(iso(nextGridBoundary(at(t), { value, unit }, 'UTC'))).toBe(expected);
  });
});

describe('gridBoundaries', () => {
  test('lists the buckets overlapping the range, including the short last bucket of a day', () => {
    const boundaries = gridBoundaries(
      at('2026-09-26T17:30:00Z'),
      at('2026-09-27T06:00:00Z'),
      { value: 5, unit: 'hours' },
      'UTC',
    );
    expect(boundaries.map(iso)).toEqual([
      '2026-09-26T15:00:00.000Z',
      '2026-09-26T20:00:00.000Z',
      '2026-09-27T00:00:00.000Z',
      '2026-09-27T05:00:00.000Z',
    ]);
  });

  test('is empty for an empty range', () => {
    expect(gridBoundaries(10, 10, { value: 1, unit: 'seconds' }, 'UTC')).toEqual([]);
  });
});

describe('dividesDay', () => {
  test.each([
    [1, 'seconds', true],
    [7, 'seconds', false],
    [45, 'seconds', true],
    [5, 'minutes', true],
    [7, 'minutes', false],
    [90, 'minutes', true],
    [6, 'hours', true],
    [5, 'hours', false],
    [36, 'hours', false],
    [2, 'days', true],
    [1, 'weeks', false],
  ] as const)('%i %s', (value, unit, expected) => {
    expect(dividesDay({ value, unit })).toBe(expected);
  });
});

describe('epochGridWidthMs', () => {
  test.each([
    [250, 'milliseconds', 250],
    [90, 'seconds', 90_000],
    [7, 'minutes', 420_000],
    [6, 'hours', 21_600_000],
    [5, 'hours', null],
    [36, 'hours', null],
    [3, 'days', 259_200_000],
    [1, 'weeks', null],
    [1, 'months', null],
    [1, 'years', null],
  ] as const)('%i %s', (value, unit, expected) => {
    expect(epochGridWidthMs({ value, unit })).toBe(expected);
  });
});
