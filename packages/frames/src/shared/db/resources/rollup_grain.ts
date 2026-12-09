import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { intervalToMs, NICE_INTERVALS } from '@noemata/std/timerange/timerange_utils.ts';
import { workflowDurationInterval } from '@noemata/frames-schema/workflows/workflow_duration.ts';

const DAY_MS = 86_400_000;

/** Parses a rollup grain and checks that coarser query buckets align with it. */
export function parseRollupGrain(
  grain: string,
): { grain: TimeInterval; grainMs: number } | { refused: string } {
  let interval: TimeInterval;
  try {
    interval = workflowDurationInterval(grain);
  } catch {
    return { refused: `grain "${grain}" is not a duration such as "1m" or "1h"` };
  }
  const grainMs = intervalToMs(interval);
  if (grainMs > DAY_MS && grainMs % DAY_MS !== 0) {
    return { refused: `grain "${grain}" is longer than a day and not a whole number of days` };
  }
  const onLadder = NICE_INTERVALS.some(
    ([ms, step]) => ms === grainMs && step.unit !== 'weeks' && step.unit !== 'months',
  );
  if (onLadder) {
    return { grain: interval, grainMs };
  }
  const coarser = NICE_INTERVALS.filter(([ms]) => ms > grainMs);
  const misfit = coarser.find(([, step]) => !grainDivides(grainMs, step));
  if (misfit !== undefined) {
    return {
      refused: `grain "${grain}" does not divide the ${misfit[1].value} ${misfit[1].unit} bucket`,
    };
  }
  return { grain: interval, grainMs };
}

/** Returns whether `bucket` aligns to whole rollup buckets in UTC. */
export function grainDivides(grainMs: number, bucket: TimeInterval): boolean {
  switch (bucket.unit) {
    case 'milliseconds':
    case 'seconds':
    case 'minutes':
    case 'days':
      return intervalToMs(bucket) % grainMs === 0;
    case 'hours':
      return intervalToMs(bucket) % grainMs === 0 && DAY_MS % grainMs === 0;
    default:
      return DAY_MS % grainMs === 0;
  }
}

/** Returns why `grainMs` cannot cascade from `sourceGrainMs`, if applicable. */
export function cascadeGrainRefusal(grainMs: number, sourceGrainMs: number): string | undefined {
  if (grainMs <= sourceGrainMs || grainMs % sourceGrainMs !== 0) {
    return `grain of ${grainMs} ms is not a coarser multiple of the source rollup's ${sourceGrainMs} ms`;
  }
  return undefined;
}

/** Returns the oldest rollup bucket retained at `nowMs`. */
export function oldestKeptBucket(
  retentionMs: number | null,
  grainMs: number,
  nowMs: number,
): number {
  if (retentionMs === null) {
    return Number.NEGATIVE_INFINITY;
  }
  return (Math.floor((nowMs - retentionMs) / grainMs) + 1) * grainMs;
}
