import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { getMeter, resetMeterCache } from './get_meter.ts';

afterEach(() => {
  metrics.disable();
  resetMeterCache();
});

describe('getMeter', () => {
  it('records without a registered MeterProvider (no-op, no throw)', () => {
    const meter = getMeter('test');
    expect(() => meter.counter('c').add(1, { a: 'b' })).not.toThrow();
    expect(() => meter.histogram('h').record(1.5)).not.toThrow();
    expect(() => meter.upDownCounter('u').add(-1)).not.toThrow();
    expect(() => meter.gauge('g').record(2)).not.toThrow();
  });

  it('memoizes the facade per scope so hot-path callers do not allocate', () => {
    expect(getMeter('scope-x')).toBe(getMeter('scope-x'));
    expect(getMeter('scope-x')).not.toBe(getMeter('scope-y'));
  });

  it('resetMeterCache drops the memoized facade', () => {
    const before = getMeter('scope-z');
    resetMeterCache();
    expect(getMeter('scope-z')).not.toBe(before);
  });

  it('records through the global provider and shares one instrument per name', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);

    // Two handles for the same (scope, name) must back the same instrument.
    getMeter('scope').histogram('latency').record(2);
    getMeter('scope').histogram('latency').record(3);
    getMeter('scope').counter('calls').add(1);
    getMeter('scope').gauge('live').record(3);
    getMeter('scope').gauge('live').record(1);

    await provider.forceFlush();

    expect(readHistogram(exporter, 'latency')).toEqual({ count: 2, sum: 5 });
    expect(readSum(exporter, 'calls')).toBe(1);
    expect(readSum(exporter, 'live')).toBe(1);
    await provider.shutdown();
  });

  it('creates one observable instrument per kind', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);

    getMeter('scope').observable('gauge', 'level', undefined, (o) => o.observe(3));
    getMeter('scope').observable('counter', 'total', undefined, (o) => o.observe(5));
    getMeter('scope').observable('up_down_counter', 'resident', undefined, (o) => o.observe(7));

    await provider.forceFlush();

    expect(
      Object.fromEntries(
        allMetrics(exporter)
          .map((m) => [
            m.descriptor.name,
            {
              kind: DataPointType[m.dataPointType],
              monotonic: m.dataPointType === DataPointType.SUM ? m.isMonotonic : null,
              value: m.dataPoints[0]?.value,
            },
          ])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      ),
    ).toEqual({
      level: { kind: 'GAUGE', monotonic: null, value: 3 },
      resident: { kind: 'SUM', monotonic: false, value: 7 },
      total: { kind: 'SUM', monotonic: true, value: 5 },
    });
    await provider.shutdown();
  });

  it('reports several instruments from one batch callback per collection', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    let reads = 0;
    const remove = getMeter('scope').batchObservable(
      {
        level: { kind: 'gauge', name: 'batch.level' },
        total: { kind: 'counter', name: 'batch.total' },
      },
      (observe) => {
        reads++;
        observe('level', 3, { state: 'a' });
        observe('total', 5);
      },
    );
    await provider.forceFlush();
    remove();
    expect({
      reads,
      values: Object.fromEntries(
        allMetrics(exporter).map((m) => [m.descriptor.name, m.dataPoints.map((p) => p.value)]),
      ),
    }).toEqual({ reads: 1, values: { 'batch.level': [3], 'batch.total': [5] } });
    await provider.shutdown();
  });
});

function allMetrics(exporter: InMemoryMetricExporter) {
  return exporter.getMetrics().flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics));
}

function readHistogram(
  exporter: InMemoryMetricExporter,
  name: string,
): { count: number; sum: number } {
  const metric = allMetrics(exporter).find((m) => m.descriptor.name === name);
  const point = metric?.dataPoints[0]?.value as { count: number; sum: number } | undefined;
  return { count: point?.count ?? 0, sum: point?.sum ?? 0 };
}

function readSum(exporter: InMemoryMetricExporter, name: string): number {
  const metric = allMetrics(exporter).find((m) => m.descriptor.name === name);
  return (metric?.dataPoints[0]?.value as number | undefined) ?? 0;
}
