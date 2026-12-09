import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { resetMeterCache } from '../../shared/metrics/get_meter.ts';
import { registerProcessMetrics } from './process_metrics.ts';

afterEach(() => {
  metrics.disable();
  resetMeterCache();
});

describe('registerProcessMetrics', () => {
  it('reports the main thread memory outside the V8 heap', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    registerProcessMetrics();
    const MIB = 1024 * 1024;
    const buffer = new ArrayBuffer(8 * MIB);

    await provider.forceFlush();
    const points = exporter
      .getMetrics()
      .flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics))
      .filter((metric) => metric.descriptor.name.startsWith('noemata.thread.memory.'))
      .flatMap((metric) =>
        metric.dataPoints.map((point) => ({
          name: metric.descriptor.name,
          attributes: point.attributes,
          holdsBuffer: (point.value as number) >= buffer.byteLength,
        })),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    const attributes = { 'noemata.thread.kind': 'main', 'noemata.thread.index': 0 };
    expect(points).toEqual([
      { name: 'noemata.thread.memory.array_buffers', attributes, holdsBuffer: true },
      { name: 'noemata.thread.memory.external', attributes, holdsBuffer: true },
    ]);
    await provider.shutdown();
  });
});
