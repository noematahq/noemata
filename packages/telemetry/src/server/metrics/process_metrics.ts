import { getHeapStatistics } from 'node:v8';
import { getMeter } from '../../shared/metrics/get_meter.ts';
import {
  METER_SCOPE_RUNTIME,
  METRIC_PROCESS_CPU_TIME,
  METRIC_PROCESS_MEMORY_USAGE,
  METRIC_THREAD_CPU_TIME,
  METRIC_THREAD_MEMORY_ARRAY_BUFFERS,
  METRIC_THREAD_MEMORY_EXTERNAL,
} from '../../shared/metrics/metric_names.ts';
import {
  ATTR_CPU_MODE,
  ATTR_NOEMATA_THREAD_INDEX,
  ATTR_NOEMATA_THREAD_KIND,
} from '../../shared/semconv.ts';

/** The {@link ATTR_NOEMATA_THREAD_KIND} value of the process's main thread. */
const MAIN_THREAD_KIND = 'main';

/** The attributes of the main thread's per-thread memory series. */
const MAIN_THREAD_ATTRIBUTES = {
  [ATTR_NOEMATA_THREAD_KIND]: MAIN_THREAD_KIND,
  [ATTR_NOEMATA_THREAD_INDEX]: 0,
};

/**
 * Registers process CPU time, main-thread CPU time, resident memory, and
 * main-thread memory outside the V8 heap. CPU readings are cumulative counters.
 * Resident memory uses an up-down counter to match the semantic convention for
 * `process.memory.usage`.
 */
export function registerProcessMetrics(): void {
  const meter = getMeter(METER_SCOPE_RUNTIME);
  meter.observable(
    'counter',
    METRIC_PROCESS_CPU_TIME,
    { description: 'Total CPU time consumed by the process', unit: 's' },
    (observable) => {
      const usage = process.cpuUsage();
      observable.observe(usage.user / 1e6, { [ATTR_CPU_MODE]: 'user' });
      observable.observe(usage.system / 1e6, { [ATTR_CPU_MODE]: 'system' });
    },
  );
  meter.observable(
    'counter',
    METRIC_THREAD_CPU_TIME,
    { description: 'CPU time consumed by one thread kind', unit: 's' },
    (observable) => {
      const usage = process.threadCpuUsage();
      const attributes = { [ATTR_NOEMATA_THREAD_KIND]: MAIN_THREAD_KIND };
      observable.observe(usage.user / 1e6, { ...attributes, [ATTR_CPU_MODE]: 'user' });
      observable.observe(usage.system / 1e6, { ...attributes, [ATTR_CPU_MODE]: 'system' });
    },
  );
  meter.observable(
    'up_down_counter',
    METRIC_PROCESS_MEMORY_USAGE,
    { description: 'Resident set size of the process', unit: 'By' },
    (observable) => {
      observable.observe(process.memoryUsage.rss());
    },
  );
  meter.observable(
    'gauge',
    METRIC_THREAD_MEMORY_ARRAY_BUFFERS,
    { description: 'ArrayBuffer bytes one thread allocated', unit: 'By' },
    (observable) => {
      observable.observe(process.memoryUsage().arrayBuffers, MAIN_THREAD_ATTRIBUTES);
    },
  );
  meter.observable(
    'gauge',
    METRIC_THREAD_MEMORY_EXTERNAL,
    { description: 'External memory V8 accounts to one thread', unit: 'By' },
    (observable) => {
      observable.observe(getHeapStatistics().external_memory, MAIN_THREAD_ATTRIBUTES);
    },
  );
}
