import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { withDeltaObservableGauges } from './delta_observable_gauges.ts';

let provider: MeterProvider | null = null;

afterEach(async () => {
  await provider?.shutdown();
  provider = null;
});

describe('withDeltaObservableGauges', () => {
  it('drops an observable gauge series once its callback stops observing it', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({
      exporter: withDeltaObservableGauges(exporter),
      exportIntervalMillis: 60_000,
    });
    provider = new MeterProvider({ readers: [reader] });
    const meter = provider.getMeter('test');
    const live = new Set(['a', 'b']);
    meter
      .createObservableGauge('observable.gauge')
      .addCallback((result) => live.forEach((key) => result.observe(1, { key })));
    meter
      .createObservableCounter('observable.counter')
      .addCallback((result) => live.forEach((key) => result.observe(1, { key })));
    const gauge = meter.createGauge('sync.gauge');
    gauge.record(1, { key: 'a' });
    gauge.record(1, { key: 'b' });

    const collect = async () => {
      exporter.reset();
      await provider!.forceFlush();
      return Object.fromEntries(
        exporter
          .getMetrics()
          .flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics))
          .map((metric) => [
            metric.descriptor.name,
            metric.dataPoints.map((point) => point.attributes['key']).sort(),
          ]),
      );
    };

    expect(await collect()).toEqual({
      'observable.gauge': ['a', 'b'],
      'observable.counter': ['a', 'b'],
      'sync.gauge': ['a', 'b'],
    });

    // The observable gauge reports only what its callback observed; the
    // counter and the synchronous gauge keep their cumulative series.
    live.delete('b');
    expect(await collect()).toEqual({
      'observable.gauge': ['a'],
      'observable.counter': ['a', 'b'],
      'sync.gauge': ['a', 'b'],
    });
  });
});
