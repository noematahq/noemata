import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { WorkflowRunProgressStore } from '../runtime/run_context.ts';
import { decodeStepValue, encodeStepValue } from '../runtime/step_value_codec.ts';
import { yieldWorkflow } from '../runtime/workflow_yield.ts';

const SEED = 'noemata.identity.initialization';
const ROWS = 'noemata.identity.initialization_rows';

/** Build one contiguous part of a silent identity baseline, then yield or return the completed seed. */
export async function initializeIdentity(options: {
  range: Timerange;
  maxSourceRangeMs: number;
  identity: string;
  merge(prior: Table | null, batch: Table): Table;
  progress: WorkflowRunProgressStore;
  query(range: Timerange): Promise<Table>;
  signal: AbortSignal;
}): Promise<Table> {
  options.signal.throwIfAborted();
  let start = options.range.start;
  let maxSourceRangeMs = options.maxSourceRangeMs;
  let prior: Table | null = null;
  const checkpoint = options.progress.get();
  if (checkpoint !== null) {
    if (!('entries' in checkpoint)) {
      throw new DetectionConfigError('identity initialization progress is incompatible.');
    }
    const meta = checkpoint.entries[SEED];
    const rows = checkpoint.entries[ROWS];
    const value = meta === undefined ? null : decodeStepValue(meta);
    if (
      value === null ||
      typeof value !== 'object' ||
      !('identity' in value) ||
      value.identity !== options.identity ||
      !('start' in value) ||
      value.start !== options.range.start ||
      !('end' in value) ||
      value.end !== options.range.end ||
      !('processed_through' in value) ||
      typeof value.processed_through !== 'number' ||
      !Number.isFinite(value.processed_through) ||
      value.processed_through <= start ||
      value.processed_through >= options.range.end ||
      !('max_source_range_ms' in value) ||
      typeof value.max_source_range_ms !== 'number' ||
      !Number.isFinite(value.max_source_range_ms) ||
      value.max_source_range_ms <= 0 ||
      rows === undefined
    ) {
      throw new DetectionConfigError(
        'identity initialization progress does not match its source and target range.',
      );
    }
    const decoded = decodeStepValue(rows);
    if (!(decoded instanceof Table)) {
      throw new DetectionConfigError('identity initialization progress has no seed table.');
    }
    start = value.processed_through;
    maxSourceRangeMs = value.max_source_range_ms;
    prior = decoded;
  }
  const end = Math.min(options.range.end, start + maxSourceRangeMs);
  if (!Number.isFinite(maxSourceRangeMs) || !(end > start)) {
    throw new DetectionConfigError('identity initialization requires a positive source range.');
  }
  const batch = await options.query({ start, end });
  options.signal.throwIfAborted();
  const combined = options.merge(prior, batch);
  if (end < options.range.end) {
    return yieldWorkflow(options.progress, {
      entries: {
        [SEED]: {
          value: {
            identity: options.identity,
            start: options.range.start,
            end: options.range.end,
            processed_through: end,
            max_source_range_ms: maxSourceRangeMs,
          },
        },
        [ROWS]: encodeStepValue(combined),
      },
    });
  }
  return combined;
}
