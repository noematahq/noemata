import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import type { ResolvedIdentityInitialization } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { BUILTIN_DEFAULT_TIMERANGE } from '../../blocks/nodes/seed_timerange.ts';

/**
 * The history a seed reads: `horizonMs` before the occurrence end, shortened to
 * `lookbackLimitMs` when the run sets one.
 */
export function identitySeedRange(
  occurrenceMs: number,
  horizonMs: number,
  lookbackLimitMs: number | null,
): Timerange {
  return {
    start: occurrenceMs - Math.min(horizonMs, lookbackLimitMs ?? horizonMs),
    end: occurrenceMs,
  };
}

/** Resolve the seed batch width against the fixed occurrence end. */
export function identityInitializationRange(
  initialization: ResolvedIdentityInitialization | undefined,
  frameDefault: ExprTimerangeInput | undefined,
  occurrenceMs: number,
  horizonMs: number,
): number {
  if (initialization !== undefined) {
    return 'batch' in initialization
      ? horizonMs
      : parseWorkflowDuration(initialization.max_source_range);
  }
  const bounds = frameDefault ?? BUILTIN_DEFAULT_TIMERANGE;
  const range = resolveRelativeTimerange(bounds.from, bounds.to ?? 'now', occurrenceMs);
  const duration = range.end - range.start;
  if (Number.isFinite(duration) && duration > 0) {
    return duration;
  }
  const fallback = resolveRelativeTimerange(
    BUILTIN_DEFAULT_TIMERANGE.from,
    BUILTIN_DEFAULT_TIMERANGE.to ?? 'now',
    occurrenceMs,
  );
  return fallback.end - fallback.start;
}
