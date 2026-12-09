import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetMeterCache, withDeltaObservableGauges } from '@noemata/telemetry';
import { nativeWorkerBackend } from './native_worker_backend.ts';
import { THREAD_STATS_MESSAGE } from './thread_stats_protocol.ts';
import { ThreadStatsRegistry } from './thread_stats_registry.ts';

afterEach(() => {
  metrics.disable();
  resetMeterCache();
});

function sample(threadId: number, kind: string, user: number, heap: number) {
  return {
    type: THREAD_STATS_MESSAGE,
    threadId,
    kind,
    cpu: { user, system: 0 },
    heap: { used: heap, limit: 1_000 },
    memory: { arrayBuffers: heap * 10, external: heap * 100 },
  } as const;
}

async function collect(exporter: InMemoryMetricExporter, provider: MeterProvider) {
  await provider.forceFlush();
  return exporter
    .getMetrics()
    .flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics))
    .flatMap((metric) =>
      metric.dataPoints.map((point) => [
        metric.descriptor.name,
        point.attributes['noemata.thread.kind'],
        point.attributes['cpu.mode'] ?? point.attributes['noemata.thread.index'],
        point.value,
      ]),
    )
    .filter(([, , mode]) => mode !== 'system')
    .sort((a, b) => String(a).localeCompare(String(b)));
}

describe('ThreadStatsRegistry', () => {
  it('sums CPU per kind across threads and reports heap and memory until a thread retires', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    const registry = new ThreadStatsRegistry();

    // Thread 1 reports 2 s then 5 s of user CPU; thread 2 (same kind) 1 s
    // and then retires; a telemetry thread 4 s.
    registry.record(sample(1, 'sql', 2_000_000, 10));
    registry.record(sample(2, 'sql', 1_000_000, 20));
    registry.record(sample(1, 'sql', 5_000_000, 30));
    registry.record(sample(3, 'telemetry', 4_000_000, 40));
    registry.retire(2);

    expect(await collect(exporter, provider)).toEqual([
      ['noemata.thread.cpu.time', 'sql', 'user', 6],
      ['noemata.thread.cpu.time', 'telemetry', 'user', 4],
      ['noemata.thread.heap.limit', 'sql', 0, 1_000],
      ['noemata.thread.heap.limit', 'telemetry', 0, 1_000],
      ['noemata.thread.heap.used', 'sql', 0, 30],
      ['noemata.thread.heap.used', 'telemetry', 0, 40],
      ['noemata.thread.memory.array_buffers', 'sql', 0, 300],
      ['noemata.thread.memory.array_buffers', 'telemetry', 0, 400],
      ['noemata.thread.memory.external', 'sql', 0, 3_000],
      ['noemata.thread.memory.external', 'telemetry', 0, 4_000],
    ]);

    // The next sample adds only CPU time since the thread's previous reading.
    exporter.reset();
    registry.record(sample(1, 'sql', 6_000_000, 35));
    expect(await collect(exporter, provider)).toContainEqual([
      'noemata.thread.cpu.time',
      'sql',
      'user',
      7,
    ]);

    // A straggler sample posted before the worker was torn down and delivered
    // after its retirement would otherwise resurrect the thread's heap
    // series and add its cumulative CPU on top of what was already counted.
    registry.retire(3);
    exporter.reset();
    registry.record(sample(3, 'telemetry', 9_000_000, 50));
    const points = await collect(exporter, provider);
    // The retired thread's sample adds no CPU time and creates no heap entry.
    expect(points).toContainEqual(['noemata.thread.cpu.time', 'telemetry', 'user', 4]);
    expect(points).toContainEqual(['noemata.thread.cpu.time', 'sql', 'user', 7]);
    expect(points.filter(([, , mode]) => mode === 'user').length).toBe(2);
    await provider.shutdown();
  });

  it('reuses the indexes of threads the pool idled out and stops exporting them', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({
      exporter: withDeltaObservableGauges(exporter),
      exportIntervalMillis: 60_000,
    });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    const registry = new ThreadStatsRegistry();
    const retired = new Set<number>();
    const lifetime = new AbortController();
    const pool = nativeWorkerBackend({
      kind: 'sql',
      resources: null,
      min_threads: 0,
      max_threads: 2,
      max_queue: 4,
      idle_timeout_ms: 20,
      onState() {},
      onError() {},
      onThreadStats: (sample) => registry.record(sample),
      onThreadExit: (threadId) => {
        retired.add(threadId);
        registry.retire(threadId);
      },
    });
    const submission = {
      filename: new URL('./testing/task.ts', import.meta.url).href,
      name: 'identify',
      transferList: [],
      signal: lifetime.signal,
      release: null,
      decode: (value: unknown) => value,
      discard: () => {},
      dispatch: null,
    };
    const threadPoints = async () => {
      exporter.reset();
      await provider.forceFlush();
      return exporter
        .getMetrics()
        .flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics))
        .filter((metric) => /^noemata\.thread\.(heap|memory)\./.test(metric.descriptor.name))
        .flatMap((metric) => metric.dataPoints.map((point) => point.attributes));
    };
    const threadIds = new Set<number>();
    const threadSeries = new Set<string>();
    try {
      for (let round = 0; round < 3; round++) {
        const results = await Promise.all([
          pool.run({ delay: 200 }, submission),
          pool.run({ delay: 200 }, submission),
        ]);
        const roundIds = results.map((result) => (result.value as { threadId: number }).threadId);
        roundIds.forEach((threadId) => threadIds.add(threadId));
        await vi.waitFor(async () => {
          const points = await threadPoints();
          expect(points.length).toBeGreaterThan(0);
          points.forEach((attributes) => threadSeries.add(JSON.stringify(attributes)));
        });
        await vi.waitFor(() => expect(roundIds.every((id) => retired.has(id))).toBe(true));
        // Once the round's threads are retired, their indexes leave the export.
        expect(await threadPoints()).toEqual([]);
      }
    } finally {
      await pool.destroy();
      lifetime.abort();
      await provider.shutdown();
    }

    // Every round ran on threads the previous round's idle timeout replaced,
    // yet the per-thread streams hold only the two indexes of a two-thread pool.
    expect(threadIds.size).toBeGreaterThanOrEqual(3);
    expect([...threadSeries].sort()).toEqual([
      JSON.stringify({ 'noemata.thread.kind': 'sql', 'noemata.thread.index': 0 }),
      JSON.stringify({ 'noemata.thread.kind': 'sql', 'noemata.thread.index': 1 }),
    ]);
  });
});
