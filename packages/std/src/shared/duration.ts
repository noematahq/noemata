/**
 * An authored duration: a positive integer count with a unit — `500ms`,
 * `30s`, `5m`, `1h`, `7d`.
 */
export type Duration = string;

/** The source of the pattern that a {@link Duration} matches, for a schema's `pattern`. */
export const DURATION_PATTERN = '^[1-9][0-9]*(ms|s|m|h|d)$';

/**
 * Pattern source for durations of whole seconds or longer, such as `30d`.
 * Retention and rollup grain fields use this pattern.
 */
export const WHOLE_SECONDS_DURATION_PATTERN = '^[1-9][0-9]*(s|m|h|d)$';

const DURATION = new RegExp(DURATION_PATTERN);

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Whether `value` is a {@link Duration}. */
export function isDuration(value: string): value is Duration {
  return DURATION.test(value);
}

/** `"5m"` → milliseconds. Throws for a string that is not a {@link Duration}. */
export function parseDuration(duration: Duration): number {
  const unit = DURATION.exec(duration)?.[1];
  if (unit === undefined) {
    throw new Error(`Invalid duration "${duration}"`);
  }
  return Number.parseInt(duration, 10) * UNIT_MS[unit]!;
}
