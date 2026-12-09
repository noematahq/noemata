import { describe, expect, it } from 'vitest';
import type {
  EffectEmitMetricGaugeRecord,
  EffectEmitMetricHistogramRecord,
  EffectEmitMetricSumRecord,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import { toExportMetricsRequest } from './otlp_metrics_json.ts';

const EXPORT_OPTIONS = {
  defaultResource: { 'service.name': 'noemata-server', 'service.version': '1.2.3' },
  scopeVersion: '1.2.3',
};

const BASE = {
  description: null,
  unit: '1',
  timestamp: 1_700_000_060_000,
  occurrence: '2026-08-31T12:05:00.000Z',
  attributes: { component: 'abc', ServiceName: 'checkout' },
  resourceAttributes: null,
  runId: 'run-1',
  stepIndex: 0,
  workflowRef: '@frames/detectors.workflows.json#slo',
  workflowTitle: 'Test workflow',
  intervalMs: null,
  workflowHash: 'h'.repeat(64),
  workflowFrame: null,
} as const;

function sumPoint(overrides: Partial<EffectEmitMetricSumRecord> = {}): EffectEmitMetricSumRecord {
  return {
    signal: 'metric_sum',
    name: 'service.errors',
    value: 4,
    startTimestamp: 1_700_000_000_000,
    ...BASE,
    ...overrides,
  };
}

type Request = {
  resourceMetrics: Array<{
    resource: { attributes: Array<{ key: string; value: unknown }> };
    scopeMetrics: Array<{
      scope: { name: string; version: string; attributes: Array<{ key: string; value: unknown }> };
      metrics: Array<Record<string, unknown>>;
    }>;
  }>;
};

function attributeMap(list: Array<{ key: string; value: unknown }>): Record<string, unknown> {
  return Object.fromEntries(list.map((kv) => [kv.key, kv.value]));
}

describe('toExportMetricsRequest', () => {
  it('reports each scheduled run interval as `noemata.workflow.interval_seconds` on its own scope', () => {
    const request = toExportMetricsRequest(
      [sumPoint({ intervalMs: 300_000 }), sumPoint({ intervalMs: 900_000 }), sumPoint()],
      EXPORT_OPTIONS,
    ) as Request;
    expect(
      request.resourceMetrics[0]!.scopeMetrics.map(
        (scoped) =>
          attributeMap(scoped.scope.attributes)['noemata.workflow.interval_seconds'] ?? null,
      ),
    ).toEqual([{ doubleValue: 300 }, { doubleValue: 900 }, null]);
  });

  it('encodes a delta sum with the point’s own bucket bounds, the workflow identity on the scope', () => {
    const request = toExportMetricsRequest([sumPoint()], EXPORT_OPTIONS) as Request;
    expect(request.resourceMetrics).toHaveLength(1);
    const [entry] = request.resourceMetrics;
    expect(attributeMap(entry!.resource.attributes)).toMatchObject({
      'service.name': { stringValue: 'noemata-server' },
      'telemetry.sdk.name': { stringValue: 'noemata' },
    });
    const [scoped] = entry!.scopeMetrics;
    expect(scoped!.scope.name).toBe('noemata.workflows');
    expect(attributeMap(scoped!.scope.attributes)).toEqual({
      'noemata.workflow.ref': { stringValue: '@frames/detectors.workflows.json#slo' },
      'noemata.workflow.title': { stringValue: 'Test workflow' },
      'noemata.workflow.step': { doubleValue: 0 },
      'noemata.workflow.hash': { stringValue: 'h'.repeat(64) },
    });
    expect(scoped!.metrics).toEqual([
      {
        name: 'service.errors',
        unit: '1',
        sum: {
          aggregationTemporality: 1,
          isMonotonic: true,
          dataPoints: [
            {
              attributes: expect.any(Array) as never,
              startTimeUnixNano: '1700000000000000000',
              timeUnixNano: '1700000060000000000',
              asDouble: 4,
            },
          ],
        },
      },
    ]);
  });

  it('uses only series identity attributes on each data point', () => {
    const request = toExportMetricsRequest([sumPoint()], EXPORT_OPTIONS) as Request;
    const metric = request.resourceMetrics[0]!.scopeMetrics[0]!.metrics[0]!;
    const point = (metric.sum as { dataPoints: Array<{ attributes: never }> }).dataPoints[0]!;
    // Only the authored attributes: an id, run, or occurrence stamp would
    // fork the series per point, per run, or per occurrence.
    expect(attributeMap(point.attributes)).toEqual({
      component: { stringValue: 'abc' },
      ServiceName: { stringValue: 'checkout' },
    });
  });

  it('encodes a gauge without an interval and a histogram with one +Inf bucket', () => {
    const gauge: EffectEmitMetricGaugeRecord = {
      signal: 'metric_gauge',
      name: 'acme.reading',
      value: 0.75,
      ...BASE,
    };
    const histogram: EffectEmitMetricHistogramRecord = {
      signal: 'metric_histogram',
      name: 'acme.latency',
      count: 12,
      sum: 340,
      startTimestamp: 1_700_000_000_000,
      ...BASE,
    };
    const request = toExportMetricsRequest([gauge, histogram], EXPORT_OPTIONS) as Request;
    const metrics = request.resourceMetrics[0]!.scopeMetrics[0]!.metrics;
    expect(metrics[0]).toEqual({
      name: 'acme.reading',
      unit: '1',
      gauge: {
        dataPoints: [
          {
            attributes: expect.any(Array) as never,
            timeUnixNano: '1700000060000000000',
            asDouble: 0.75,
          },
        ],
      },
    });
    expect(metrics[1]).toEqual({
      name: 'acme.latency',
      unit: '1',
      histogram: {
        aggregationTemporality: 1,
        dataPoints: [
          {
            attributes: expect.any(Array) as never,
            startTimeUnixNano: '1700000000000000000',
            timeUnixNano: '1700000060000000000',
            count: '12',
            sum: 340,
            bucketCounts: ['12'],
            explicitBounds: [],
          },
        ],
      },
    });
  });

  it('merges points under one metric per descriptor, and splits differing descriptors', () => {
    const request = toExportMetricsRequest(
      [
        sumPoint(),
        sumPoint({ value: 6, timestamp: 1_700_000_120_000, startTimestamp: 1_700_000_060_000 }),
        sumPoint({ unit: 's' }),
      ],
      EXPORT_OPTIONS,
    ) as Request;
    const metrics = request.resourceMetrics[0]!.scopeMetrics[0]!.metrics;
    expect(metrics).toHaveLength(2);
    expect((metrics[0]!.sum as { dataPoints: unknown[] }).dataPoints).toHaveLength(2);
    expect(metrics[1]).toMatchObject({ unit: 's' });
  });

  it('groups by resource identity and by workflow scope, like the logs encoder', () => {
    const request = toExportMetricsRequest(
      [
        sumPoint(),
        sumPoint({ workflowRef: '@frames/detectors.workflows.json#other' }),
        sumPoint({ resourceAttributes: { 'service.name': 'checkout' } }),
      ],
      EXPORT_OPTIONS,
    ) as Request;
    expect(request.resourceMetrics).toHaveLength(2);
    expect(request.resourceMetrics[0]!.scopeMetrics).toHaveLength(2);
    expect(attributeMap(request.resourceMetrics[1]!.resource.attributes)['service.name']).toEqual({
      stringValue: 'checkout',
    });
  });
});
