import type { TimeInterval, TimeUnit } from '@noemata/std/timerange/timerange_types.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';

export type DurationInput = number | string | TimeInterval;

// Maps short suffixes to std's canonical TimeUnit names so the ms-per-unit
// table stays a single source of truth (std's TIME_UNIT_MS).
const SUFFIX_UNITS: Record<string, TimeUnit> = {
  ms: 'milliseconds',
  s: 'seconds',
  m: 'minutes',
  h: 'hours',
  d: 'days',
};

const PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/;

/**
 * Normalize a duration into milliseconds.
 *
 * Accepts a raw `number` (interpreted as ms), a `TimeInterval` from
 * `@noemata/std`, or a shorthand string like `"30s"`, `"1m"`, `"500ms"`.
 */
export function durationToMs(input: DurationInput): number {
  if (typeof input === 'number') {
    return input;
  }
  if (typeof input === 'string') {
    const match = PATTERN.exec(input.trim());
    if (!match) {
      throw new Error(`Invalid duration: "${input}" (expected "<n><ms|s|m|h|d>")`);
    }
    return intervalToMs({ value: Number(match[1]), unit: SUFFIX_UNITS[match[2]] });
  }
  return intervalToMs(input);
}
