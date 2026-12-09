import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, expect, it } from 'vitest';
import { withDeltaObservableGauges } from './delta_observable_gauges.ts';
import { resetMeterCache } from './get_meter.ts';
import {
  enableQueryPreparationMetrics,
  observeQueryCache,
  recordQueryCacheLookup,
  recordQueryParse,
  recordQueryTemplate,
} from './query_preparation.ts';

afterEach(() => {
  metrics.disable();
  resetMeterCache();
});

it('exports aggregate live occupancy, lookup outcomes and parsing work, then removes observers', async () => {
  const first = { size: 2, keyCharacters: 9 };
  const second = { size: 1, keyCharacters: 3 };
  // Caches can exist before the SDK, and two dialects can share one cache.
  observeQueryCache('expression', first);
  observeQueryCache('expression', first);
  observeQueryCache('expression', second);
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({
        exporter: withDeltaObservableGauges(exporter),
        exportIntervalMillis: 60_000,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(provider);
  recordQueryCacheLookup('expression', 'hit');
  recordQueryParse('expression', 'ok');
  recordQueryTemplate('compose');
  await provider.forceFlush();
  expect(exporter.getMetrics()).toEqual([]);
  const stop = enableQueryPreparationMetrics();
  const collect = async () => {
    exporter.reset();
    await provider.forceFlush();
    const points: Array<[string, number]> = [];
    for (const resource of exporter.getMetrics()) {
      for (const scope of resource.scopeMetrics) {
        for (const metric of scope.metrics) {
          if (
            metric.dataPointType !== DataPointType.SUM &&
            metric.dataPointType !== DataPointType.GAUGE
          ) {
            continue;
          }
          for (const point of metric.dataPoints) {
            const attributes = point.attributes;
            if (
              attributes['noemata.query.cache'] !== 'expression' &&
              attributes['noemata.query.cache'] !== undefined
            ) {
              continue;
            }
            const suffix =
              attributes['noemata.query.outcome'] ??
              attributes['noemata.template.operation'] ??
              attributes['noemata.sql.position'] ??
              '';
            points.push([`${metric.descriptor.name}:${suffix}`, point.value]);
          }
        }
      }
    }
    return Object.fromEntries(points.sort());
  };
  try {
    recordQueryCacheLookup('expression', 'hit');
    recordQueryCacheLookup('expression', 'miss');
    recordQueryCacheLookup('expression', 'bypass');
    recordQueryCacheLookup('expression', 'invalidated');
    recordQueryParse('expression', 'ok');
    recordQueryParse('expression', 'error');
    recordQueryTemplate('compose');
    expect(await collect()).toEqual({
      'noemata.query.cache.entries:': 3,
      'noemata.query.cache.instances:': 2,
      'noemata.query.cache.key.characters:': 12,
      'noemata.query.cache.lookups:hit': 1,
      'noemata.query.cache.lookups:miss': 1,
      'noemata.query.cache.lookups:bypass': 1,
      'noemata.query.cache.lookups:invalidated': 1,
      'noemata.query.sql.parses:ok': 1,
      'noemata.query.sql.parses:error': 1,
      'noemata.query.template.operations:compose': 1,
    });
    first.size = 1;
    first.keyCharacters = 3;
    second.size = 0;
    second.keyCharacters = 0;
    const changed = await collect();
    expect([
      changed['noemata.query.cache.entries:'],
      changed['noemata.query.cache.key.characters:'],
    ]).toEqual([1, 3]);
    stop();
    recordQueryCacheLookup('expression', 'hit');
    const stopped = await collect();
    expect(stopped['noemata.query.cache.entries:']).toBeUndefined();
    expect(stopped['noemata.query.cache.lookups:hit']).toBe(1);
  } finally {
    stop();
    await provider.shutdown();
  }
});
