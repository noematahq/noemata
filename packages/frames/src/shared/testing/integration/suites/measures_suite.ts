import { describe, expect, it } from 'vitest';
import type { Resolution } from '@noemata/std/resolution.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ViewTimeseriesScalar } from '@noemata/frames-schema/view/view_definition.ts';
import type { TelemetryTableKey } from '../frames_integration_context.ts';
import {
  CANONICAL_DATASET,
  COUNTER_METRIC,
  GAUGE_METRIC,
  canonicalMetricSeries,
  type MetricSeries,
} from '../fixtures/datasets.ts';
import { timeseriesFrame } from '../fixtures/frames.ts';
import { inCanonicalWindow } from '../helpers/canonical_window.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const COUNTER: ViewTimeseriesScalar = {
  counter: {
    value: 'Value',
    where: `MetricName = '${COUNTER_METRIC}'`,
    temporality: 'cumulative',
  },
};
const RATE: ViewTimeseriesScalar = { rate: { of: 'Increase' } };
const LEVEL_LATEST: ViewTimeseriesScalar = {
  level: { value: 'Value', where: `MetricName = '${GAUGE_METRIC}'`, combine: 'sum' },
};
const LEVEL_PEAK: ViewTimeseriesScalar = {
  level: {
    value: 'Value',
    where: `MetricName = '${GAUGE_METRIC}'`,
    reduce: 'max',
    combine: 'max',
  },
};

/** A series' rise: the sum of its per-sample increases, which is what a counter reads. */
function seriesRise(series: MetricSeries): number {
  return series.samples.reduce(
    (rise, sample, index) =>
      index === 0 ? rise : rise + Math.max(0, sample.value - series.samples[index - 1].value),
    0,
  );
}

/** A series' own elapsed seconds — first sample to last, which is what a rate divides by. */
function seriesSeconds(series: MetricSeries): number {
  const { samples } = series;
  return (samples[samples.length - 1].timestampMs - samples[0].timestampMs) / 1000;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Measures, through the engine. The compiler's own tests assert the SQL a
 * measure lowers to; this asserts what the number *is* — recomputed in plain JS
 * from the same records the database ingested, so a lowering that is
 * well-formed and wrong still fails.
 *
 * Three properties, each the reason a measure exists rather than hand-written
 * SQL:
 *
 * - a counter is exact at every grain, so its per-bucket readings sum to the
 *   reading of the whole window;
 * - a rate divides each series' rise by that series' own elapsed time, which
 *   differs from the group's rise over the group's span whenever a group holds
 *   series of different lifetimes;
 * - a level folds per series before combining, so `latest` × `sum` is the
 *   newest reading of each series added, not a fold over the raw rows.
 */
export function runMeasuresSuite(get: GetSuiteContext): void {
  /**
   * Settle one probe over a `timeseries` view of `table` in the canonical
   * window, and return its rows.
   */
  async function measureQuery(options: {
    table: TelemetryTableKey;
    measures: Record<string, ViewTimeseriesScalar>;
    sql: (table: string) => string;
    resolution?: Resolution;
    columns: string[];
    sortBy?: string[];
  }): Promise<Record<string, unknown>[]> {
    let rows: Record<string, unknown>[] = [];
    await withFrame(
      get,
      (data) => timeseriesFrame(data.tableName(options.table), options.measures),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        const name = data.tableName(options.table);
        const query =
          options.resolution === undefined
            ? { '@expr/query': options.sql(name) }
            : {
                '@expr/timeseries_query': {
                  sql: options.sql(name),
                  resolution: options.resolution,
                },
              };
        const snapshot = await harness.settle(inCanonicalWindow(probe(query)));
        expect(harness.errors).toEqual([]);
        rows = tableToRows(readProbeValue<Table>(snapshot), {
          columns: options.columns,
          ...(options.sortBy ? { sortBy: options.sortBy } : {}),
        });
      },
    );
    return rows;
  }

  const counterSeries = (): MetricSeries[] => canonicalMetricSeries(COUNTER_METRIC);
  const gaugeSeries = (): MetricSeries[] => canonicalMetricSeries(GAUGE_METRIC);

  describe('measures', () => {
    it("reads a cumulative counter as the window's total increase", async () => {
      const rows = await measureQuery({
        table: 'metricsSum',
        measures: { Increase: COUNTER },
        sql: (m) => `SELECT Increase FROM ${m}`,
        columns: ['Increase'],
      });
      expect(rows).toEqual([{ Increase: sum(counterSeries().map(seriesRise)) }]);
    });

    it("sums a counter's per-bucket readings to the reading of the whole window", async () => {
      // The property a per-bucket `max - min` does not have: the step across a
      // bucket boundary belongs to the bucket its later sample lands in, so
      // nothing is dropped and nothing is double-counted.
      const rows = await measureQuery({
        table: 'metricsSum',
        measures: { Increase: COUNTER },
        sql: (m) => `SELECT _time_bucket, Increase FROM ${m} GROUP BY _time_bucket`,
        resolution: 'low',
        columns: ['_time_bucket', 'Increase'],
        sortBy: ['_time_bucket'],
      });
      const total = sum(counterSeries().map(seriesRise));
      // The readings span more than one bucket, so the sum only comes out right
      // if each boundary step lands in exactly one of them.
      expect(rows.length).toBeGreaterThan(1);
      expect(sum(rows.map((row) => Number(row.Increase ?? 0)))).toBe(total);
    });

    it("divides a rate by each series' own elapsed time, not the group's span", async () => {
      const rows = await measureQuery({
        table: 'metricsSum',
        measures: { Increase: COUNTER, IncreaseRate: RATE },
        sql: (m) => `SELECT ServiceName, Increase, IncreaseRate FROM ${m} GROUP BY ServiceName`,
        columns: ['ServiceName', 'Increase', 'IncreaseRate'],
        sortBy: ['ServiceName'],
      });

      const byService = new Map<string, MetricSeries[]>();
      for (const series of counterSeries()) {
        byService.set(series.service, [...(byService.get(series.service) ?? []), series]);
      }
      for (const row of rows) {
        const group = byService.get(row.ServiceName as string)!;
        const perSeries = sum(group.map((series) => seriesRise(series) / seriesSeconds(series)));
        expect(Number(row.IncreaseRate)).toBeCloseTo(perSeries, 9);
      }

      // `web` emits two routes whose lifetimes differ, so the group-wide
      // division a naive rate would do lands somewhere else entirely.
      const web = byService.get('web')!;
      const groupWide =
        sum(web.map(seriesRise)) / Math.max(...web.map((series) => seriesSeconds(series)));
      const webRow = rows.find((row) => row.ServiceName === 'web')!;
      expect(Number(webRow.IncreaseRate)).not.toBeCloseTo(groupWide, 6);
    });

    it('reads a level as latest × sum, and a peak as max × max', async () => {
      const rows = await measureQuery({
        table: 'metricsGauge',
        measures: { Level: LEVEL_LATEST, Peak: LEVEL_PEAK },
        sql: (m) => `SELECT Level, Peak FROM ${m}`,
        columns: ['Level', 'Peak'],
      });
      const latest = sum(
        gaugeSeries().map((series) => series.samples[series.samples.length - 1].value),
      );
      const peak = Math.max(
        ...gaugeSeries().flatMap((series) => series.samples.map((sample) => sample.value)),
      );
      expect(rows).toEqual([{ Level: latest, Peak: peak }]);
    });
  });
}
