import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { floorToGrid, gridBoundaries } from '@noemata/std/timerange/time_grid.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { CLICKHOUSE_INTERVAL_UNIT } from '@noemata/clickhouse-sql/dialect.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { createTestClient } from '../../testing/test_client.ts';

/**
 * The time grid (`floorToGrid`, `gridBoundaries`) against ClickHouse's
 * `toStartOfInterval(t, INTERVAL n unit, 'UTC')`. Each case checks that both
 * floor every probe timestamp to the same bucket start, and that the grid
 * enumerates exactly the distinct bucket starts ClickHouse produces over the
 * probes.
 */

interface AlignmentCase {
  name: string;
  start: number;
  end: number;
  interval: TimeInterval;
}

const utc = (s: string): number => new Date(`${s}Z`).getTime();

const CASES: AlignmentCase[] = [
  {
    name: '5-minute over 1 hour, aligned',
    start: utc('2026-05-16T00:00:00'),
    end: utc('2026-05-16T01:00:00'),
    interval: { value: 5, unit: 'minutes' },
  },
  {
    name: '5-minute over 1 hour, mid-bucket start',
    start: utc('2026-05-16T00:02:37.500'),
    end: utc('2026-05-16T01:17:00'),
    interval: { value: 5, unit: 'minutes' },
  },
  {
    name: '250ms over 5 seconds, sub-second',
    start: utc('2026-05-16T00:00:00.300'),
    end: utc('2026-05-16T00:00:05.100'),
    interval: { value: 250, unit: 'milliseconds' },
  },
  {
    name: '1-hour over 2 days',
    start: utc('2026-05-16T13:37:00'),
    end: utc('2026-05-18T04:00:00'),
    interval: { value: 1, unit: 'hours' },
  },
  {
    name: '1-day over 1 week, non-midnight start',
    start: utc('2026-05-14T13:30:00'),
    end: utc('2026-05-21T05:00:00'),
    interval: { value: 1, unit: 'days' },
  },
  {
    name: '1-week (ISO Monday), Thursday-anchored start',
    start: utc('2026-05-14T00:00:00'),
    end: utc('2026-06-15T00:00:00'),
    interval: { value: 1, unit: 'weeks' },
  },
  {
    name: '1-month over 4 months, mid-month start',
    start: utc('2026-01-15T10:00:00'),
    end: utc('2026-05-01T00:00:00'),
    interval: { value: 1, unit: 'months' },
  },
  {
    name: '3-month (quarter) over 1 year',
    start: utc('2026-02-01T00:00:00'),
    end: utc('2027-02-01T00:00:00'),
    interval: { value: 3, unit: 'months' },
  },
  {
    name: '1-year across leap year',
    start: utc('2023-06-15T00:00:00'),
    end: utc('2026-01-01T00:00:00'),
    interval: { value: 1, unit: 'years' },
  },
  {
    name: '7-second, not dividing a minute',
    start: utc('2026-05-16T00:00:03'),
    end: utc('2026-05-16T00:03:00'),
    interval: { value: 7, unit: 'seconds' },
  },
  {
    name: '90-second, longer than a minute',
    start: utc('2026-05-16T00:00:03'),
    end: utc('2026-05-16T00:30:00'),
    interval: { value: 90, unit: 'seconds' },
  },
  {
    name: '7-minute, not dividing an hour',
    start: utc('2026-05-16T00:01:00'),
    end: utc('2026-05-16T03:00:00'),
    interval: { value: 7, unit: 'minutes' },
  },
  {
    name: '90-minute, longer than an hour',
    start: utc('2026-05-16T00:01:00'),
    end: utc('2026-05-17T03:00:00'),
    interval: { value: 90, unit: 'minutes' },
  },
  {
    name: '5-hour, restarting at midnight',
    start: utc('2026-05-16T13:37:00'),
    end: utc('2026-05-18T04:00:00'),
    interval: { value: 5, unit: 'hours' },
  },
  {
    name: '36-hour, longer than a day',
    start: utc('2026-05-16T13:37:00'),
    end: utc('2026-05-20T04:00:00'),
    interval: { value: 36, unit: 'hours' },
  },
  {
    name: '2-day across a month end',
    start: utc('2026-01-20T13:30:00'),
    end: utc('2026-03-05T00:00:00'),
    interval: { value: 2, unit: 'days' },
  },
  {
    name: '3-day across a month end',
    start: utc('2026-01-20T13:30:00'),
    end: utc('2026-03-05T00:00:00'),
    interval: { value: 3, unit: 'days' },
  },
  {
    name: '2-week',
    start: utc('2026-05-14T00:00:00'),
    end: utc('2026-08-15T00:00:00'),
    interval: { value: 2, unit: 'weeks' },
  },
  {
    name: '3-week',
    start: utc('2026-05-14T00:00:00'),
    end: utc('2026-10-15T00:00:00'),
    interval: { value: 3, unit: 'weeks' },
  },
  {
    name: '5-month across years',
    start: utc('2025-02-15T00:00:00'),
    end: utc('2027-06-01T00:00:00'),
    interval: { value: 5, unit: 'months' },
  },
  {
    name: '7-month across years',
    start: utc('2024-02-15T00:00:00'),
    end: utc('2028-06-01T00:00:00'),
    interval: { value: 7, unit: 'months' },
  },
  {
    name: '7-year',
    start: utc('2001-06-15T00:00:00'),
    end: utc('2030-01-01T00:00:00'),
    interval: { value: 7, unit: 'years' },
  },
];

function buildProbeTimestamps(start: number, end: number, interval: TimeInterval): number[] {
  // Range edges, every grid boundary and the millisecond on either side of it,
  // and four evenly spaced interior points.
  const probes = new Set<number>();
  probes.add(start);
  probes.add(end - 1);
  for (const ts of gridBoundaries(start, end, interval, 'UTC')) {
    probes.add(ts);
    if (ts > start) {
      probes.add(ts - 1);
    }
    if (ts + 1 < end) {
      probes.add(ts + 1);
    }
  }
  const span = end - start;
  for (let k = 1; k < 5; k++) {
    probes.add(start + Math.floor((span * k) / 5));
  }
  return [...probes].filter((t) => t >= start && t < end).sort((a, b) => a - b);
}

interface BucketRow {
  t: string;
  b: string;
}

async function fetchBucketsForProbes(
  client: ClickHouseClientLike,
  probes: number[],
  interval: TimeInterval,
): Promise<Map<number, number>> {
  const chUnit = CLICKHOUSE_INTERVAL_UNIT[interval.unit];
  // Materialize the probe list inside ClickHouse via `arrayJoin` to
  // keep the round-trip to a single query.
  const sql = `
    SELECT
      toString(t) AS t,
      toString(
        toUnixTimestamp64Milli(
          toDateTime64(
            toStartOfInterval(
              fromUnixTimestamp64Milli(CAST(t AS Int64)),
              INTERVAL ${interval.value} ${chUnit},
              'UTC'
            ),
            3,
            'UTC'
          )
        )
      ) AS b
    FROM (SELECT arrayJoin({probes:Array(Int64)}) AS t)
  `;
  const rs = await client.query({
    query: sql,
    query_params: { probes },
    format: 'JSONEachRow',
  });
  const rows = (await rs.json()) as BucketRow[];
  return new Map(rows.map((r) => [Number(r.t), Number(r.b)]));
}

describe('time grid vs ClickHouse toStartOfInterval', () => {
  let client: ClickHouseClientLike;

  beforeAll(() => {
    client = createTestClient();
  });

  afterAll(async () => {
    await client.close();
  });

  for (const c of CASES) {
    test(c.name, async () => {
      const probes = buildProbeTimestamps(c.start, c.end, c.interval);
      const chByProbe = await fetchBucketsForProbes(client, probes, c.interval);

      const jsByProbe = new Map(probes.map((t) => [t, floorToGrid(t, c.interval, 'UTC')]));

      // Each probe floors to the same bucket start.
      const mismatches: Array<{ t: number; ch: number; js: number }> = [];
      for (const t of probes) {
        const ch = chByProbe.get(t)!;
        const js = jsByProbe.get(t)!;
        if (ch !== js) {
          mismatches.push({ t, ch, js });
        }
      }
      expect(mismatches, `floor mismatches: ${JSON.stringify(mismatches.slice(0, 5))}`).toEqual([]);

      // The grid lists exactly the bucket starts ClickHouse produced.
      const jsGrid = new Set(gridBoundaries(c.start, c.end, c.interval, 'UTC'));
      const chBuckets = new Set(chByProbe.values());
      expect(jsGrid).toEqual(chBuckets);
    });
  }
});
