import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { DURATION_PATTERN, parseDuration, type Duration } from '@noemata/std/duration.ts';
import type { TimeInterval, TimeUnit } from '@noemata/std/timerange/timerange_types.ts';
import { workflowsDocument } from '../schema_documents.ts';

/** An authored duration: an integer count with a unit — `500ms`, `30s`, `5m`, `1h`, `7d`. */
export type WorkflowDuration = Duration;

export const workflowDurationSchema: Schema<WorkflowDuration> = workflowsDocument.def(
  'WorkflowDuration',
  ts.string({
    pattern: DURATION_PATTERN,
    description: 'A duration: an integer count with a unit (ms|s|m|h|d), e.g. "30s" or "5m".',
  }),
);

/** An authored offset: a {@link WorkflowDuration} that may also be zero, e.g. `0s`. */
export type WorkflowOffset = string;

export const workflowOffsetSchema: Schema<WorkflowOffset> = workflowsDocument.def(
  'WorkflowOffset',
  ts.string({
    pattern: '^(0|[1-9][0-9]*)(ms|s|m|h|d)$',
    description:
      'An offset: a non-negative integer count with a unit (ms|s|m|h|d), e.g. "0s" or "30s".',
  }),
);

const DURATION_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** `"5m"` → milliseconds. Throws on a zero count; the schema's pattern guarantees the shape. */
export function parseWorkflowDuration(duration: WorkflowDuration): number {
  return parseDuration(duration);
}

/** `"0s"` or `"30s"` → milliseconds. The schema's pattern guarantees the shape. */
export function parseWorkflowOffset(offset: WorkflowOffset): number {
  const match = /^(0|[1-9][0-9]*)(ms|s|m|h|d)$/.exec(offset);
  if (!match) {
    throw new Error(`Invalid offset "${offset}"`);
  }
  return Number(match[1]) * DURATION_MS[match[2]];
}

const DURATION_UNIT: Record<string, TimeUnit> = {
  ms: 'milliseconds',
  s: 'seconds',
  m: 'minutes',
  h: 'hours',
  d: 'days',
};

/** `"5m"` → `{ value: 5, unit: 'minutes' }`, the query layer's interval shape. */
export function workflowDurationInterval(duration: WorkflowDuration): TimeInterval {
  const match = /^([1-9][0-9]*)(ms|s|m|h|d)$/.exec(duration);
  if (!match) {
    throw new Error(`Invalid duration "${duration}"`);
  }
  return { value: Number(match[1]), unit: DURATION_UNIT[match[2]]! };
}
