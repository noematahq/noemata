import { describe, expect, it } from 'vitest';
import type { Resolution } from '@noemata/std/resolution.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  MINUTE_MS,
  WINDOW_DURATION_MS,
  WINDOW_END_MS,
  WINDOW_START_MS,
} from '../fixtures/clock.ts';
import { bucketGrid } from '../../../time/time_context.ts';
import { CANONICAL_DATASET, spanBatch } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { inCanonicalWindow } from '../helpers/canonical_window.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { bucketIntervalMs, countsByBucket, expectedBucketGridMs } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

function countInRange(start: number, end: number): number {
  return CANONICAL_DATASET.spans.filter((s) => s.startMs >= start && s.startMs < end).length;
}

interface TimeseriesResult {
  rows: Record<string, unknown>[];
  /** The grid the result's time context reports, in epoch milliseconds. */
  reportedGrid: number[] | undefined;
  /** The grid derived independently of the engine, from the window + resolution. */
  grid: number[];
  counts: Map<number, number>;
}

/**
 * Time-range behavior, exercised through the engine: a `_timerange` context
 * binding scopes `@expr/query`, and `@expr/timeseries_query` reports the bucket
 * grid its rows sit on, which `@expr/densify` completes.
 */
export function runTimerangeSuite(get: GetSuiteContext): void {
  /**
   * Run a `@expr/timeseries_query` over the canonical window at `resolution`,
   * optionally densified, and return its rows and reported grid beside the
   * independently-derived grid and per-bucket counts. When `ingest` is false
   * the window has no data, so the query returns nothing.
   */
  async function settleTimeseries(
    resolution: Resolution,
    options: { ingest: boolean; densify?: boolean },
  ): Promise<TimeseriesResult> {
    let rows: Record<string, unknown>[] = [];
    let reportedGrid: number[] | undefined;
    await withFrame(
      get,
      (data) => tracesViewFrame(data.tableName('traces')),
      async ({ harness, data }) => {
        if (options.ingest) {
          await data.ingest(CANONICAL_DATASET);
        }
        const query = {
          '@expr/timeseries_query': {
            sql:
              `SELECT _time_bucket, count(*) AS cnt FROM ${data.tableName('traces')} ` +
              `GROUP BY _time_bucket ORDER BY _time_bucket`,
            resolution,
          },
        };
        const snapshot = await harness.settle(
          inCanonicalWindow(
            probe(
              options.densify
                ? { '@expr/densify': [query, { along: '_time_bucket', by: [], fill: null }] }
                : query,
            ),
          ),
        );
        expect(harness.errors).toEqual([]);
        const table = readProbeValue<Table>(snapshot);
        const time = table.meta.time;
        const reported = time === undefined ? undefined : bucketGrid(time);
        reportedGrid = reported === undefined ? undefined : Array.from(reported);
        rows = tableToRows(table, {
          columns: ['_time_bucket', 'cnt'],
          sortBy: ['_time_bucket'],
        });
      },
    );
    const grid = expectedBucketGridMs({ start: WINDOW_START_MS, end: WINDOW_END_MS, resolution });
    const counts = options.ingest
      ? countsByBucket(
          CANONICAL_DATASET.spans,
          bucketIntervalMs(WINDOW_START_MS, WINDOW_END_MS, resolution),
        )
      : new Map<number, number>();
    return { rows, reportedGrid, grid, counts };
  }

  describe('time range', () => {
    it('scopes a query to the active timerange', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const start = WINDOW_START_MS;
          const end = WINDOW_START_MS + 11 * MINUTE_MS;
          const snapshot = await harness.settle({
            '@block/context': {
              extend: { _timerange: { '@expr/literal': { start, end } } },
              block: probe({
                '@expr/query': `SELECT count(*) AS cnt FROM ${data.tableName('traces')}`,
              }),
            },
          });
          expect(harness.errors).toEqual([]);
          expect(tableToRows(readProbeValue<Table>(snapshot), { columns: ['cnt'] })).toEqual([
            { cnt: countInRange(start, end) },
          ]);
        },
      );
    });

    it('returns the buckets it found and reports the grid they sit on', async () => {
      // The database's own bucket boundaries, and the grid the client derives
      // from the same window and resolution, have to agree bucket for bucket.
      const { rows, reportedGrid, grid, counts } = await settleTimeseries('low', { ingest: true });
      expect(reportedGrid).toEqual(grid);
      const populated = [...counts.keys()].sort((left, right) => left - right);
      expect(rows.map((row) => row._time_bucket)).toEqual(populated);
      expect(rows.map((row) => row.cnt)).toEqual(populated.map((bucket) => counts.get(bucket)));
    });

    it('reports the same grid at high resolution', async () => {
      const { reportedGrid, grid } = await settleTimeseries('high', { ingest: true });
      expect(reportedGrid).toEqual(grid);
    });

    it('densifies the reported grid, filling the buckets the query skipped', async () => {
      const { rows, grid, counts } = await settleTimeseries('low', {
        ingest: true,
        densify: true,
      });
      expect(rows.map((row) => row._time_bucket)).toEqual(grid);
      expect(rows.map((row) => row.cnt)).toEqual(grid.map((b) => counts.get(b) ?? null));
    });

    it('returns no rows when the window has no data, grid or not', async () => {
      const { rows, reportedGrid, grid } = await settleTimeseries('low', {
        ingest: false,
        densify: true,
      });
      // The grid still describes what the window covers; densifying an empty
      // result would stand a wall of nulls in for a query that found nothing.
      expect(reportedGrid).toEqual(grid);
      expect(rows).toEqual([]);
    });

    // A `timerange: { transform: { shift } }` carried on an @expr/query must
    // apply to the timerange WHERE filter that a level's spec injects
    // for a view table (not just the explicit `timerange` macro), so a
    // context-driven shift on a view-backed query returns the comparison
    // window.
    it('shifts the queried window with timerange.transform shift: previous_period', async () => {
      // An earlier batch in the previous period and a recent batch in the
      // active window; the shift should move the query onto the earlier one.
      const earlier = spanBatch({
        service: 'shift',
        startMs: WINDOW_START_MS - WINDOW_DURATION_MS + 5 * MINUTE_MS,
        stepMs: MINUTE_MS,
        durationsMs: [10, 10, 10],
      });
      const recent = spanBatch({
        service: 'shift',
        startMs: WINDOW_START_MS + 5 * MINUTE_MS,
        stepMs: MINUTE_MS,
        durationsMs: [10, 10, 10, 10, 10],
      });

      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(earlier);
          await data.ingest(recent);
          const traces = data.tableName('traces');
          const window = {
            start: WINDOW_START_MS,
            end: WINDOW_END_MS,
            comparison: { value: -1, unit: 'hours' },
          };

          const base = await harness.settle({
            '@block/context': {
              extend: { _timerange: { '@expr/literal': window } },
              block: probe({ '@expr/query': `SELECT count(*) AS cnt FROM ${traces}` }),
            },
          });
          expect(tableToRows(readProbeValue<Table>(base), { columns: ['cnt'] })).toEqual([
            { cnt: recent.spans.length },
          ]);

          const shifted = await harness.settle({
            '@block/context': {
              extend: { _timerange: { '@expr/literal': window } },
              block: probe({
                // Structured form so the engine threads + lowers the transform
                // (the bare { sql } form is treated as a plain fragment and
                // drops the option).
                '@expr/query': {
                  from: traces,
                  select: { as: { cnt: 'count(*)' } },
                  timerange: { transform: { shift: 'previous_period' } },
                },
              }),
            },
          });
          expect(tableToRows(readProbeValue<Table>(shifted), { columns: ['cnt'] })).toEqual([
            { cnt: earlier.spans.length },
          ]);
          expect(harness.errors).toEqual([]);
        },
      );
    });
  });
}
