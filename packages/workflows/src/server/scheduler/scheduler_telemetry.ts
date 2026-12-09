import {
  getMeter,
  METER_SCOPE_WORKFLOWS,
  METRIC_SCHEDULER_CAPACITY,
  METRIC_SCHEDULER_LEASES_HELD,
  METRIC_SCHEDULER_RUNS_INFLIGHT,
  METRIC_SCHEDULER_RUNS_PENDING,
  METRIC_SCHEDULER_TICK_DURATION,
  METRIC_SCHEDULER_TICKS,
  METRIC_WORKFLOW_RUN_DURATION,
  SECONDS_BUCKET_BOUNDARIES,
  withActiveSpan,
} from '@noemata/telemetry';
import { ATTR_NOEMATA_JOURNAL_SLOTS } from '@noemata/telemetry/semconv';

const meter = getMeter(METER_SCOPE_WORKFLOWS);

/**
 * Scheduler instruments, created once. Gauges record values when dispatcher
 * state changes, such as a pull or settle. Histograms and the tick counter
 * record each event.
 */
export const schedulerMetrics = {
  ticks: meter.counter(METRIC_SCHEDULER_TICKS, {
    description: 'Scheduler ticks by outcome',
    unit: '{tick}',
  }),
  tickDuration: meter.histogram(METRIC_SCHEDULER_TICK_DURATION, {
    description: 'Duration of a scheduler tick',
    unit: 's',
    advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES },
  }),
  runsInflight: meter.gauge(METRIC_SCHEDULER_RUNS_INFLIGHT, {
    description: 'Runs admitted on this instance and not yet settled',
    unit: '{run}',
  }),
  runsPending: meter.gauge(METRIC_SCHEDULER_RUNS_PENDING, {
    description: 'Due occurrences and resumes queued on this instance',
    unit: '{run}',
  }),
  capacity: meter.gauge(METRIC_SCHEDULER_CAPACITY, {
    description: 'Run capacity of this instance',
    unit: '{run}',
  }),
  leasesHeld: meter.gauge(METRIC_SCHEDULER_LEASES_HELD, {
    description: 'Lease keys this instance holds',
    unit: '{lease}',
  }),
  runDuration: meter.histogram(METRIC_WORKFLOW_RUN_DURATION, {
    description: 'Duration of a workflow run from admission to its recorded finish',
    unit: 's',
    advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES },
  }),
};

/**
 * Adds one span around each journal or cursor-store call, including its
 * file-store calls. Checkpoint and finish spans then appear together in a
 * trace, with child spans showing the cost of each storage operation.
 */
export function journaled<T>(operation: string, slots: number, run: () => Promise<T>): Promise<T> {
  return withActiveSpan(
    `journal.${operation}`,
    { scope: METER_SCOPE_WORKFLOWS, attributes: { [ATTR_NOEMATA_JOURNAL_SLOTS]: slots } },
    run,
  );
}
