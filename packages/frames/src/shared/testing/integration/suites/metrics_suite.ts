import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import type { TelemetryTableKey } from '../frames_integration_context.ts';
import {
  CANONICAL_DATASET,
  EXP_HISTOGRAM_METRIC,
  HISTOGRAM_METRIC,
  SUMMARY_METRIC,
} from '../fixtures/datasets.ts';
import { singleTableFrame } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows, type TableToRowsOptions } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const CANONICAL_METRICS = CANONICAL_DATASET.metrics ?? [];

/**
 * Scalar (sum/gauge) points for `metric`, as ServiceName/Value rows. A service
 * emits several samples, and one route each on two routes, so the rows are
 * ordered by both columns — ordering on the service alone leaves ties the
 * database is free to return in any order.
 */
function scalarRows(metric: string): { ServiceName: string; Value: number }[] {
  return CANONICAL_METRICS.flatMap((point) =>
    (point.kind === 'sum' || point.kind === 'gauge') && point.metric === metric
      ? [{ ServiceName: point.service, Value: point.value }]
      : [],
  ).sort((a, b) => a.ServiceName.localeCompare(b.ServiceName) || a.Value - b.Value);
}

/**
 * Metrics signal across all five OTLP instrument families: counter
 * (`otel_metrics_sum`), gauge (`_gauge`), explicit-bucket histogram
 * (`_histogram`), exponential histogram (`_exponential_histogram`), and pre-aggregated
 * summary (`_summary`). Each is queried through the engine over a
 * `TimeUnix`-timestamped view, and expected aggregates are recomputed from the
 * same neutral records that were ingested.
 */
export function runMetricsSuite(get: GetSuiteContext): void {
  async function metricsQuery(
    table: TelemetryTableKey,
    buildSql: (metrics: string) => string,
    rowOptions?: TableToRowsOptions,
  ): Promise<Record<string, unknown>[]> {
    let rows: Record<string, unknown>[] = [];
    await withFrame(
      get,
      (data) => singleTableFrame(data.tableName(table), 'TimeUnix'),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        const snapshot = await harness.settle(
          probe({ '@expr/query': buildSql(data.tableName(table)) }),
        );
        expect(harness.errors).toEqual([]);
        rows = tableToRows(readProbeValue<Table>(snapshot), rowOptions);
      },
    );
    return rows;
  }

  describe('metrics', () => {
    it('reads counter (sum) values per service', async () => {
      const rows = await metricsQuery(
        'metricsSum',
        (m) =>
          `SELECT ServiceName, Value FROM ${m} WHERE MetricName = 'requests.total' ORDER BY ServiceName, Value`,
        { columns: ['ServiceName', 'Value'], sortBy: ['ServiceName', 'Value'] },
      );
      expect(rows).toEqual(scalarRows('requests.total'));
    });

    it('reads gauge values per service', async () => {
      const rows = await metricsQuery(
        'metricsGauge',
        (m) =>
          `SELECT ServiceName, Value FROM ${m} WHERE MetricName = 'memory.used' ORDER BY ServiceName, Value`,
        { columns: ['ServiceName', 'Value'], sortBy: ['ServiceName', 'Value'] },
      );
      expect(rows).toEqual(scalarRows('memory.used'));
    });

    it('sums counter values across services', async () => {
      const rows = await metricsQuery(
        'metricsSum',
        (m) => `SELECT sum(Value) AS total FROM ${m} WHERE MetricName = 'requests.total'`,
        { columns: ['total'] },
      );
      const expected = CANONICAL_METRICS.flatMap((point) =>
        point.kind === 'sum' && point.metric === 'requests.total' ? [point.value] : [],
      ).reduce((sum, value) => sum + value, 0);
      expect(rows).toEqual([{ total: expected }]);
    });

    it('reads histogram count and sum per service', async () => {
      const rows = await metricsQuery(
        'metricsHistogram',
        (m) =>
          `SELECT ServiceName, Count, Sum FROM ${m} WHERE MetricName = '${HISTOGRAM_METRIC}' ORDER BY ServiceName`,
        { columns: ['ServiceName', 'Count', 'Sum'], sortBy: ['ServiceName'] },
      );
      const expected = CANONICAL_METRICS.flatMap((point) =>
        point.kind === 'histogram' && point.metric === HISTOGRAM_METRIC
          ? [
              {
                ServiceName: point.service,
                Count: point.observations.length,
                Sum: point.observations.reduce((sum, value) => sum + value, 0),
              },
            ]
          : [],
      ).sort((a, b) => a.ServiceName.localeCompare(b.ServiceName));
      expect(rows).toEqual(expected);
    });

    it('reads summary count and sum per service', async () => {
      const rows = await metricsQuery(
        'metricsSummary',
        (m) =>
          `SELECT ServiceName, Count, Sum FROM ${m} WHERE MetricName = '${SUMMARY_METRIC}' ORDER BY ServiceName`,
        { columns: ['ServiceName', 'Count', 'Sum'], sortBy: ['ServiceName'] },
      );
      const expected = CANONICAL_METRICS.flatMap((point) =>
        point.kind === 'summary' && point.metric === SUMMARY_METRIC
          ? [{ ServiceName: point.service, Count: point.count, Sum: point.sum }]
          : [],
      ).sort((a, b) => a.ServiceName.localeCompare(b.ServiceName));
      expect(rows).toEqual(expected);
    });

    it('reads exponential histogram count, sum, scale and zero count per service', async () => {
      const rows = await metricsQuery(
        'metricsExpHistogram',
        (m) =>
          `SELECT ServiceName, Count, Sum, Scale, ZeroCount FROM ${m} WHERE MetricName = '${EXP_HISTOGRAM_METRIC}' ORDER BY ServiceName`,
        { columns: ['ServiceName', 'Count', 'Sum', 'Scale', 'ZeroCount'], sortBy: ['ServiceName'] },
      );
      const expected = CANONICAL_METRICS.flatMap((point) =>
        point.kind === 'expHistogram' && point.metric === EXP_HISTOGRAM_METRIC
          ? [
              {
                ServiceName: point.service,
                Count: point.count,
                Sum: point.sum,
                Scale: point.scale,
                ZeroCount: point.zeroCount,
              },
            ]
          : [],
      ).sort((a, b) => a.ServiceName.localeCompare(b.ServiceName));
      expect(rows).toEqual(expected);
    });
  });
}
