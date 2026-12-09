import { Session } from 'node:inspector/promises';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { threadId, isMainThread } from 'node:worker_threads';
import * as v8 from 'node:v8';

/** One instance per isolate. Call start/finish through worker tasks when atomics are enabled. */
/** @param {string} directory @param {string} name */
export function createDiagnostics(directory, name) {
  mkdirSync(directory, { recursive: true });
  /** @param {string} suffix */
  const path = (suffix) => join(directory, `${name}.${suffix}`);
  const session = new Session();
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  /** @type {PerformanceObserver | undefined} */
  let observer;
  let started = false;
  /** @param {Record<string, unknown>} event */
  const record = (event) =>
    appendFileSync(
      path('events.jsonl'),
      `${JSON.stringify({
        time_origin_ms: performance.timeOrigin,
        elapsed_ms: performance.now(),
        unix_ms: Date.now(),
        thread_id: threadId,
        ...event,
      })}\n`,
    );
  const sample = () =>
    record({
      event: 'memory',
      memory: process.memoryUsage(),
      heap: v8.getHeapStatistics(),
      spaces: v8.getHeapSpaceStatistics(),
      thread_cpu: process.threadCpuUsage(),
      process_cpu: process.cpuUsage(),
    });
  /** @param {string} phase @param {boolean} snapshot */
  function checkpoint(phase, snapshot) {
    record({ event: 'phase', phase });
    sample();
    if (isMainThread && process.platform === 'linux') {
      /** @type {Record<string, string | string[]>} */
      const files = Object.fromEntries(
        ['smaps', 'smaps_rollup', 'status', 'maps'].map((file) => [
          file,
          readFileSync(`/proc/self/${file}`, 'utf8'),
        ]),
      );
      files.threads = readdirSync('/proc/self/task').flatMap((tid) => {
        try {
          return [readFileSync(`/proc/self/task/${tid}/stat`, 'utf8')];
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return [];
          }
          throw error;
        }
      });
      writeFileSync(path(`${phase}.native.json`), JSON.stringify(files));
    }
    if (snapshot) {
      v8.writeHeapSnapshot(path(`${phase}.heapsnapshot`));
    }
  }
  async function collect() {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!global.gc) {
        throw new Error('Diagnostics require --expose-gc');
      }
      global.gc();
    }
  }
  return {
    async start() {
      if (started) {
        throw new Error(`Diagnostics already started: ${name}`);
      }
      await collect();
      checkpoint('warm', true);
      session.connect();
      await session.post('Profiler.enable');
      await session.post('Profiler.setSamplingInterval', { interval: 1000 });
      await session.post('HeapProfiler.startSampling', {
        samplingInterval: 1048576,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
      await session.post('Profiler.start');
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          record({
            event: 'gc',
            start_ms: entry.startTime,
            duration_ms: entry.duration,
            detail: 'detail' in entry ? entry.detail : null,
          });
        }
      });
      observer.observe({ entryTypes: ['gc'] });
      timer = setInterval(sample, 250);
      timer.unref();
      started = true;
      record({
        event: 'profiles-start',
        allocation_sampling_bytes: 1048576,
        cpu_interval_us: 1000,
      });
    },
    async stop() {
      if (!started) {
        throw new Error(`Diagnostics not started: ${name}`);
      }
      clearInterval(timer);
      const cpu = await session.post('Profiler.stop');
      const allocations = await session.post('HeapProfiler.stopSampling');
      session.disconnect();
      observer?.disconnect();
      writeFileSync(path('cpuprofile'), JSON.stringify(cpu.profile));
      writeFileSync(path('heapprofile'), JSON.stringify(allocations.profile));
      checkpoint('completed', false);
      record({ event: 'profiles-stop' });
    },
    /** @param {string} phase */
    async retained(phase) {
      await collect();
      checkpoint(phase, true);
    },
  };
}
