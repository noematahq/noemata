import { metrics, trace } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, expect, it, vi } from 'vitest';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import {
  resetMeterCache,
  METRIC_WORKER_TASK_DURATION,
  METRIC_WORKER_QUEUE_PENDING,
  METRIC_WORKER_TASKS_PENDING,
  METRIC_WORKER_THREADS,
} from '@noemata/telemetry';
import {
  ATTR_ERROR_TYPE,
  ATTR_NOEMATA_CANCELLED,
  ATTR_NOEMATA_WORKER_MODE,
  ATTR_NOEMATA_WORKER_OUTCOME,
  ATTR_NOEMATA_WORKER_QUEUE_WAIT,
  ATTR_NOEMATA_WORKER_RUN,
  ATTR_NOEMATA_WORKER_STATE,
} from '@noemata/telemetry/semconv';
import { FakeWorker } from './testing/fake_browser_worker.ts';
import { browserWorkerBackend } from './browser_worker_backend.ts';
import { WorkerPoolManager } from './worker_pool_manager.ts';
import { epochNow } from './worker_task_timing.ts';
import { identifyTask } from './testing/identify_task.ts';

afterEach(() => {
  metrics.disable();
  trace.disable();
  resetMeterCache();
  vi.unstubAllGlobals();
});

it.each(['inline', 'server', 'browser'] as const)(
  'records outcomes and releases counters in %s mode',
  async (mode) => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.instances = [];
    resetMeterCache();
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const provider = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 })],
    });
    const spans = new InMemorySpanExporter();
    const tracer = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spans)] });
    metrics.setGlobalMeterProvider(provider);
    trace.setGlobalTracerProvider(tracer);
    const lifetime = new AbortController();
    const pool = new WorkerPoolManager(
      { enabled: mode !== 'inline', kinds: { cpu: { max_threads: 1, max_queue: 0 } } },
      {
        backend: mode === 'browser' ? browserWorkerBackend : nativeWorkerBackend,
        resources: () => null,
        signal: lifetime.signal,
      },
    );
    const task = pool.register('cpu', {
      filename: new URL('./testing/task.ts', import.meta.url),
      name: 'identify',
      inline: identifyTask,
      encode: (value: { delay: number; fail?: boolean }) => ({
        value,
        transferList: [],
        release: null,
      }),
      decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
      dispatch: null,
      discard: () => {},
    });
    try {
      const first = task.run({ delay: 5 }, { signal: lifetime.signal });
      await expect(task.run({ delay: 0 }, { signal: lifetime.signal })).rejects.toThrow(
        'task limit',
      );
      if (mode === 'browser') {
        FakeWorker.instances[0]!.ready();
        FakeWorker.instances[0]!.finish();
      }
      await first;
      const failed = expect(
        task.run({ delay: 0, fail: true }, { signal: lifetime.signal }),
      ).rejects.toThrow('task failed');
      if (mode === 'browser') {
        await Promise.resolve();
        await Promise.resolve();
        const worker = FakeWorker.instances[0]!;
        worker.respond({
          id: worker.requests.at(-1)!.id,
          error: { name: 'Error', message: 'task failed' },
        });
      }
      await failed;
      await expect(
        task.run({ delay: 0 }, { signal: AbortSignal.abort('cancelled') }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await pool.close();
      await provider.forceFlush();
      const all = exporter
        .getMetrics()
        .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics));
      const duration = all.find(
        (metric) => metric.descriptor.name === METRIC_WORKER_TASK_DURATION,
      )!;
      expect(
        duration.dataPoints.map((point) => point.attributes[ATTR_NOEMATA_WORKER_OUTCOME]).sort(),
      ).toEqual(['cancelled', 'completed', 'failed', 'rejected']);
      const cancellation = duration.dataPoints.find(
        (point) => point.attributes[ATTR_NOEMATA_WORKER_OUTCOME] === 'cancelled',
      )!;
      expect(cancellation.attributes).not.toHaveProperty(ATTR_ERROR_TYPE);
      for (const name of [METRIC_WORKER_TASKS_PENDING, METRIC_WORKER_THREADS]) {
        expect(
          all
            .find((metric) => metric.descriptor.name === name)!
            .dataPoints.map((point) => point.value),
        ).toEqual(name === METRIC_WORKER_THREADS ? [0, 0] : [0]);
      }
      const taskSpans = spans.getFinishedSpans().filter((span) => span.name === 'worker.task');
      expect(taskSpans).toHaveLength(4);
      expect(
        taskSpans.find((span) => span.attributes[ATTR_NOEMATA_WORKER_OUTCOME] === 'cancelled')
          ?.attributes[ATTR_NOEMATA_CANCELLED],
      ).toBe(true);
    } finally {
      lifetime.abort();
      await pool.destroy();
      await Promise.all([provider.shutdown(), tracer.shutdown()]);
    }
  },
);

it.each(['server', 'browser'] as const)(
  'reports worker gauges as tasks queue, run, cancel, and complete in %s mode',
  async (mode) => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.instances = [];
    resetMeterCache();
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const provider = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 })],
    });
    metrics.setGlobalMeterProvider(provider);
    /** The latest worker-mode thread and queue gauges. */
    const gauges = async () => {
      await provider.forceFlush();
      const latest = exporter
        .getMetrics()
        .at(-1)!
        .scopeMetrics.flatMap((scope) => scope.metrics);
      const value = (name: string, state?: string) =>
        latest
          .find((metric) => metric.descriptor.name === name)
          ?.dataPoints.find(
            (point) =>
              point.attributes[ATTR_NOEMATA_WORKER_MODE] === 'worker' &&
              point.attributes[ATTR_NOEMATA_WORKER_STATE] === state,
          )?.value;
      return {
        idle: value(METRIC_WORKER_THREADS, 'idle'),
        busy: value(METRIC_WORKER_THREADS, 'busy'),
        queued: value(METRIC_WORKER_QUEUE_PENDING),
      };
    };
    const reaches = (expected: Awaited<ReturnType<typeof gauges>>) =>
      vi.waitFor(async () => expect(await gauges()).toEqual(expected), { timeout: 5_000 });
    const lifetime = new AbortController();
    const pool = new WorkerPoolManager(
      {
        enabled: true,
        kinds: { cpu: { min_threads: 1, max_threads: 1, max_queue: 1, idle_timeout_ms: 60_000 } },
      },
      {
        backend: mode === 'browser' ? browserWorkerBackend : nativeWorkerBackend,
        resources: () => null,
        signal: lifetime.signal,
      },
    );
    const task = pool.register('cpu', {
      filename: new URL('./testing/task.ts', import.meta.url),
      name: 'identify',
      inline: identifyTask,
      encode: (value: { delay: number }) => ({ value, transferList: [], release: null }),
      decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
      dispatch: null,
      discard: () => {},
    });
    const worker = () => FakeWorker.instances.at(-1)!;
    /** Completes the running task of a browser worker; server tasks complete on their own. */
    const finish = () => {
      if (mode === 'browser') {
        worker().finish();
      }
    };
    try {
      if (mode === 'browser') {
        worker().ready();
      }
      await reaches({ idle: 1, busy: 0, queued: 0 });
      // A server task completes on its own, so the next two readings must fall
      // within its delay while other test files load the machine.
      const first = task.run({ delay: 2_000 }, { signal: lifetime.signal });
      await reaches({ idle: 0, busy: 1, queued: 0 });
      const second = task.run({ delay: 0 }, { signal: lifetime.signal });
      await reaches({ idle: 0, busy: 1, queued: 1 });
      finish();
      await first;
      await reaches({ idle: 0, busy: 1, queued: 0 });
      finish();
      await second;
      await reaches({ idle: 1, busy: 0, queued: 0 });

      const running = new AbortController();
      const cancelledRunning = expect(
        task.run({ delay: 10_000 }, { signal: running.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await reaches({ idle: 0, busy: 1, queued: 0 });
      const queued = new AbortController();
      const cancelledQueued = expect(
        task.run({ delay: 0 }, { signal: queued.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await reaches({ idle: 0, busy: 1, queued: 1 });
      queued.abort();
      await cancelledQueued;
      await reaches({ idle: 0, busy: 1, queued: 0 });
      running.abort();
      await cancelledRunning;
      if (mode === 'server') {
        // The cancelled task's worker is terminated and replaced.
        await reaches({ idle: 1, busy: 0, queued: 0 });
      } else {
        // The browser worker keeps the cancelled task until it responds.
        await reaches({ idle: 0, busy: 1, queued: 0 });
        worker().finish();
        await reaches({ idle: 1, busy: 0, queued: 0 });
      }
    } finally {
      lifetime.abort();
      await pool.destroy();
      await provider.shutdown();
    }
  },
);

it('splits a queued task into its wait for the thread and its run on it', async () => {
  const spans = new InMemorySpanExporter();
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spans)] }),
  );
  // The pool manager reads a task's submission time just before it calls `run`.
  let lastSubmittedBy = 0;
  const submissionBackend: typeof nativeWorkerBackend = (options) => {
    const pool = nativeWorkerBackend(options);
    return {
      register: (filename) => pool.register(filename),
      run: (value, submission) => {
        lastSubmittedBy = epochNow();
        return pool.run(value, submission);
      },
      destroy: () => pool.destroy(),
      state: () => pool.state(),
    };
  };
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    { enabled: true, kinds: { cpu: { max_threads: 1, max_queue: 4 } } },
    { backend: submissionBackend, signal: lifetime.signal, resources: () => null },
  );
  const task = pool.register('cpu', {
    filename: new URL('./testing/task.ts', import.meta.url),
    name: 'identify',
    inline: identifyTask,
    encode: (value: { delay: number }) => ({ value, transferList: [], release: null }),
    decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
    dispatch: null,
    discard: () => {},
  });
  try {
    // One thread, two tasks: the second waits out the first's run.
    const submittedFrom = epochNow();
    await Promise.all([
      task.run({ delay: 30 }, { signal: lifetime.signal }),
      task.run({ delay: 30 }, { signal: lifetime.signal }),
    ]);
    const [first, second] = spans
      .getFinishedSpans()
      .filter((span) => span.name === 'worker.task')
      .map((span) => ({
        wait: Number(span.attributes[ATTR_NOEMATA_WORKER_QUEUE_WAIT]),
        run: Number(span.attributes[ATTR_NOEMATA_WORKER_RUN]),
      }))
      .sort((a, b) => a.wait - b.wait);
    expect(first!.run).toBeGreaterThanOrEqual(0.025);
    expect(second!.run).toBeGreaterThanOrEqual(0.025);
    // The second task starts once the first has run. Its wait counts from its
    // own submission, which follows the first's by at most `submissionGap`.
    const submissionGap = (lastSubmittedBy - submittedFrom) / 1000;
    expect(second!.wait - first!.wait).toBeGreaterThanOrEqual(first!.run - submissionGap);
  } finally {
    lifetime.abort();
    await pool.destroy();
  }
});
