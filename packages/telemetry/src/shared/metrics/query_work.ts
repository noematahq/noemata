import {
  ATTR_NOEMATA_COMPONENT,
  ATTR_NOEMATA_QUERY_PHASE,
  ATTR_NOEMATA_QUERY_OUTCOME,
} from '../semconv.ts';
import { activeComponent } from '../tracing/component_context.ts';
import { enableQueryPreparationMetrics, recordQueryParse } from './query_preparation.ts';
import { getMeter } from './get_meter.ts';
import {
  METER_SCOPE_FRAMES,
  METRIC_QUERY_WORK_DURATION,
  METRIC_QUERY_WORK_CPU_TIME,
} from './metric_names.ts';

/** Synchronous phases of Noemata query preparation. */
export type QueryWorkPhase =
  'parse' | 'bind_view' | 'lower_measures' | 'plan' | 'compile' | 'render' | 'bind_request';

const options = {
  unit: 's',
  advice: {
    explicitBucketBoundaries: [
      0.000001, 0.000005, 0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 1,
    ],
  },
};
const meter = getMeter(METER_SCOPE_FRAMES);
const duration = meter.histogram(METRIC_QUERY_WORK_DURATION, {
  ...options,
  description: 'Synchronous query preparation elapsed time, excluding measured child phases',
});
const cpuTime = meter.histogram(METRIC_QUERY_WORK_CPU_TIME, {
  ...options,
  description: 'Query preparation thread CPU time, excluding measured child phases',
});

interface Recording {
  /** Cumulative thread CPU seconds, or null when the runtime has no CPU clock. */
  cpu: (() => number) | null;
  preparation: boolean;
}

interface Work {
  childrenElapsed: number;
  childrenCPU: number;
}

interface Sample {
  phase: QueryWorkPhase;
  elapsed: number;
  cpu: number | null;
  outcome: 'ok' | 'error';
}

let recording: Recording | undefined;
let active: Work | undefined;
let samples: Sample[] = [];

/** Enables phase metrics for a provider's lifetime, with optional cache, parser and template diagnostics. */
export function enableQueryWorkMetrics(
  cpu: (() => number) | null,
  preparation: boolean,
): () => void {
  const enabled = { cpu, preparation };
  recording = enabled;
  const stopPreparation = preparation ? enableQueryPreparationMetrics() : undefined;
  return () => {
    stopPreparation?.();
    if (recording === enabled) {
      recording = undefined;
    }
  };
}

/**
 * Measures synchronous work with exclusive phase costs. Never pass asynchronous work.
 * Metrics are recorded after the outermost callback, outside its measured duration.
 */
export function measureQueryWork<T>(
  phase: QueryWorkPhase,
  work: () => T & (T extends PromiseLike<unknown> ? never : unknown),
): T {
  const config = recording;
  if (config === undefined) {
    return work();
  }
  const parent = active;
  const current: Work = { childrenElapsed: 0, childrenCPU: 0 };
  active = current;
  const startCPU = config.cpu?.() ?? null;
  const start = performance.now();
  let outcome: Sample['outcome'] = 'error';
  try {
    const result = work();
    outcome = 'ok';
    return result;
  } finally {
    const elapsed = (performance.now() - start) / 1000;
    const cpu = startCPU === null ? null : config.cpu!() - startCPU;
    active = parent;
    if (parent !== undefined) {
      parent.childrenElapsed += elapsed;
      parent.childrenCPU += cpu ?? 0;
    }
    samples.push({
      phase,
      elapsed: Math.max(0, elapsed - current.childrenElapsed),
      cpu: cpu === null ? null : Math.max(0, cpu - current.childrenCPU),
      outcome,
    });
    if (parent === undefined) {
      const completed = samples;
      samples = [];
      const component = activeComponent();
      for (const sample of completed) {
        const attributes = {
          [ATTR_NOEMATA_QUERY_PHASE]: sample.phase,
          [ATTR_NOEMATA_QUERY_OUTCOME]: sample.outcome,
          ...(component === undefined ? {} : { [ATTR_NOEMATA_COMPONENT]: component }),
        };
        duration.record(sample.elapsed, attributes);
        if (sample.cpu !== null) {
          cpuTime.record(sample.cpu, attributes);
        }
      }
    }
  }
}

/** Counts actual SQL parsing, including failures, and attributes its exclusive time to parsing. */
export function measureQueryParse<T>(
  position:
    | 'statement'
    | 'expression'
    | 'relation'
    | 'from_clause'
    | 'sort_item'
    | 'grouping_element'
    | 'name',
  work: () => T & (T extends PromiseLike<unknown> ? never : unknown),
): T {
  if (recording?.preparation !== true) {
    return work();
  }
  return measureQueryWork('parse', () => {
    try {
      const result = work();
      recordQueryParse(position, 'ok');
      return result;
    } catch (error) {
      recordQueryParse(position, 'error');
      throw error;
    }
  });
}
