import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';

/**
 * The widest window live testing reads by default. Tests check that
 * queries run, so a short window that returns quickly is preferred over the
 * window a user would see.
 */
export const DEFAULT_TEST_MAX_WINDOW_MS = 15 * 60_000;

/** `range` shortened to its last `maxWindowMs`; unchanged when it is already that short. */
export function capTimerange(range: AbsoluteTimerange, maxWindowMs: number): AbsoluteTimerange {
  return range.end - range.start <= maxWindowMs
    ? range
    : { start: range.end - maxWindowMs, end: range.end };
}

/** The windows a test state samples in, narrowest first. */
export type TestWindows = [AbsoluteTimerange, ...AbsoluteTimerange[]];

/**
 * Returns `declared` capped to its last `maxWindowMs`. If the cap shortens the
 * range, also returns `declared` so tests can widen when the capped range has
 * no sampleable value.
 */
export function testWindows(declared: AbsoluteTimerange, maxWindowMs: number): TestWindows {
  const capped = capTimerange(declared, maxWindowMs);
  return capped === declared ? [capped] : [capped, declared];
}
