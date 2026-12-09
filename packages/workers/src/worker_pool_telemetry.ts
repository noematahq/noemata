import {
  getMeter,
  METER_SCOPE_WORKERS,
  METRIC_WORKER_TASK_DURATION,
  METRIC_WORKER_TASKS_PENDING,
  METRIC_WORKER_THREADS,
  METRIC_WORKER_QUEUE_PENDING,
  SECONDS_BUCKET_BOUNDARIES,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_WORKER_KIND,
  ATTR_NOEMATA_WORKER_MODE,
  ATTR_NOEMATA_WORKER_OUTCOME,
  ATTR_NOEMATA_WORKER_STATE,
} from '@noemata/telemetry/semconv';
import type { WorkerPool } from './worker_pool_backend.ts';

const meter = getMeter(METER_SCOPE_WORKERS);
export const taskDuration = meter.histogram(METRIC_WORKER_TASK_DURATION, {
  unit: 's',
  advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES },
});
export const pendingTasks = meter.upDownCounter(METRIC_WORKER_TASKS_PENDING, { unit: '{task}' });
const threads = meter.gauge(METRIC_WORKER_THREADS, { unit: '{thread}' });
const queued = meter.gauge(METRIC_WORKER_QUEUE_PENDING, { unit: '{task}' });

type Attributes = Readonly<Record<string, string>>;

interface ModeAttributes {
  readonly task: Attributes;
  readonly completed: Attributes;
  readonly idle: Attributes;
  readonly busy: Attributes;
}

/** Metric attributes for each mode of one worker kind. */
export interface WorkerKindAttributes {
  readonly inline: ModeAttributes;
  readonly worker: ModeAttributes;
}

export function workerKindAttributes(kind: string): WorkerKindAttributes {
  const mode = (value: 'inline' | 'worker'): ModeAttributes => {
    const task = { [ATTR_NOEMATA_WORKER_KIND]: kind, [ATTR_NOEMATA_WORKER_MODE]: value };
    return {
      task,
      completed: { ...task, [ATTR_NOEMATA_WORKER_OUTCOME]: 'completed' },
      idle: { ...task, [ATTR_NOEMATA_WORKER_STATE]: 'idle' },
      busy: { ...task, [ATTR_NOEMATA_WORKER_STATE]: 'busy' },
    };
  };
  return { inline: mode('inline'), worker: mode('worker') };
}

/** Record backend state without retaining workers or resetting lifetime summaries. */
export function recordPoolState(attributes: WorkerKindAttributes, pool: WorkerPool | null): void {
  if (pool === null) {
    const { idle, busy, task } = attributes.inline;
    threads.record(0, idle);
    threads.record(0, busy);
    queued.record(0, task);
    return;
  }
  const { idle, busy, task } = attributes.worker;
  const state = pool.state();
  threads.record(state.idle, idle);
  threads.record(state.threads - state.idle, busy);
  queued.record(state.queued, task);
}
