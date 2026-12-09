import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableQueryWorkMetrics, measureQueryParse, measureQueryWork } from './query_work.ts';
import { resetMeterCache } from './get_meter.ts';

afterEach(() => {
  metrics.disable();
  resetMeterCache();
  vi.restoreAllMocks();
});

async function capture(cpu: (() => number) | null, work: () => void, preparation = false) {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 })],
  });
  metrics.setGlobalMeterProvider(provider);
  const stop = enableQueryWorkMetrics(cpu, preparation);
  try {
    work();
    await provider.forceFlush();
    return exporter
      .getMetrics()
      .flatMap((resource) =>
        resource.scopeMetrics.flatMap((scope) =>
          scope.metrics.flatMap((metric) =>
            metric.dataPointType === DataPointType.HISTOGRAM
              ? metric.dataPoints.map((point) => ({
                  name: metric.descriptor.name,
                  unit: metric.descriptor.unit,
                  attributes: point.attributes,
                  count: point.value.count,
                  sum: Number(point.value.sum?.toFixed(6)),
                }))
              : [],
          ),
        ),
      )
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  } finally {
    stop();
    await provider.shutdown();
  }
}

describe('query work metrics', () => {
  it('skips parser clocks unless preparation diagnostics are enabled', async () => {
    const cpu = vi.fn(() => 0);
    const failure = new Error('parse failed');
    const points = await capture(cpu, () => {
      const now = vi.spyOn(performance, 'now');
      expect(measureQueryParse('statement', () => 42)).toBe(42);
      expect(() =>
        measureQueryParse('expression', () => {
          throw failure;
        }),
      ).toThrow(failure);
      expect({ cpu: cpu.mock.calls.length, elapsed: now.mock.calls.length }).toEqual({
        cpu: 0,
        elapsed: 0,
      });
      now.mockRestore();
    });
    expect(points).toEqual([]);
  });

  it('includes parser timings when preparation diagnostics are enabled', async () => {
    const points = await capture(
      null,
      () => {
        const clock = vi.spyOn(performance, 'now');
        [0, 1, 2, 3].forEach((time) => clock.mockReturnValueOnce(time));
        measureQueryParse('statement', () => 42);
        expect(() =>
          measureQueryParse('expression', () => {
            throw new Error('parse failed');
          }),
        ).toThrow('parse failed');
      },
      true,
    );
    expect(points.map(({ attributes, count, sum }) => ({ attributes, count, sum }))).toEqual([
      {
        attributes: { 'noemata.query.phase': 'parse', 'noemata.query.outcome': 'error' },
        count: 1,
        sum: 0.001,
      },
      {
        attributes: { 'noemata.query.phase': 'parse', 'noemata.query.outcome': 'ok' },
        count: 1,
        sum: 0.001,
      },
    ]);
  });

  it('exports exclusive elapsed and thread CPU seconds for nested phases', async () => {
    const clock = vi.spyOn(performance, 'now');
    [0, 10, 30, 100].forEach((time) => clock.mockReturnValueOnce(time));
    const cpu = vi.fn<() => number>();
    [0, 0.01, 0.025, 0.06].forEach((time) => cpu.mockReturnValueOnce(time));
    const points = await capture(cpu, () => {
      expect(measureQueryWork('compile', () => measureQueryWork('render', () => 42))).toBe(42);
    });
    expect(points).toEqual([
      {
        name: 'noemata.query.work.cpu.time',
        unit: 's',
        attributes: { 'noemata.query.phase': 'compile', 'noemata.query.outcome': 'ok' },
        count: 1,
        sum: 0.045,
      },
      {
        name: 'noemata.query.work.cpu.time',
        unit: 's',
        attributes: { 'noemata.query.phase': 'render', 'noemata.query.outcome': 'ok' },
        count: 1,
        sum: 0.015,
      },
      {
        name: 'noemata.query.work.duration',
        unit: 's',
        attributes: { 'noemata.query.phase': 'compile', 'noemata.query.outcome': 'ok' },
        count: 1,
        sum: 0.08,
      },
      {
        name: 'noemata.query.work.duration',
        unit: 's',
        attributes: { 'noemata.query.phase': 'render', 'noemata.query.outcome': 'ok' },
        count: 1,
        sum: 0.02,
      },
    ]);
  });

  it('records failures, restores nesting, and omits CPU when the runtime has no CPU clock', async () => {
    const clock = vi.spyOn(performance, 'now');
    [0, 1, 3, 4, 5, 6].forEach((time) => clock.mockReturnValueOnce(time));
    const failure = new Error('compile failed');
    const points = await capture(null, () => {
      expect(() =>
        measureQueryWork('compile', () =>
          measureQueryWork('render', () => {
            throw failure;
          }),
        ),
      ).toThrow(failure);
      measureQueryWork('compile', () => 1);
    });
    expect(
      points.map(({ name, attributes, count, sum }) => ({ name, attributes, count, sum })),
    ).toEqual([
      {
        name: 'noemata.query.work.duration',
        attributes: { 'noemata.query.phase': 'compile', 'noemata.query.outcome': 'error' },
        count: 1,
        sum: 0.002,
      },
      {
        name: 'noemata.query.work.duration',
        attributes: { 'noemata.query.phase': 'compile', 'noemata.query.outcome': 'ok' },
        count: 1,
        sum: 0.001,
      },
      {
        name: 'noemata.query.work.duration',
        attributes: { 'noemata.query.phase': 'render', 'noemata.query.outcome': 'error' },
        count: 1,
        sum: 0.002,
      },
    ]);
  });

  it('does not read clocks after telemetry teardown', () => {
    const cpu = vi.fn(() => 0);
    const stop = enableQueryWorkMetrics(cpu, true);
    stop();
    const now = vi.spyOn(performance, 'now');
    expect(measureQueryWork('plan', () => 42)).toBe(42);
    expect(measureQueryParse('statement', () => 43)).toBe(43);
    expect({ cpu: cpu.mock.calls.length, elapsed: now.mock.calls.length }).toEqual({
      cpu: 0,
      elapsed: 0,
    });
  });
});
