const NANOS_PER_MILLI = 1_000_000n;

export type TimeInput = number | bigint | Date;

/**
 * Normalize a time value into Unix nanoseconds. `number` is interpreted as
 * milliseconds since epoch (matching `Date.now()`); `bigint` is taken as
 * nanoseconds directly.
 */
export function toUnixNano(time: TimeInput): bigint {
  if (typeof time === 'bigint') {
    return time;
  }
  if (time instanceof Date) {
    return BigInt(time.getTime()) * NANOS_PER_MILLI;
  }
  return BigInt(Math.trunc(time)) * NANOS_PER_MILLI;
}

export type DurationInput = number | bigint;

/**
 * Normalize a duration. `number` is milliseconds, `bigint` is nanoseconds.
 */
export function toDurationNano(duration: DurationInput): bigint {
  if (typeof duration === 'bigint') {
    return duration;
  }
  return BigInt(Math.trunc(duration)) * NANOS_PER_MILLI;
}

/** Normalize a {@link TimeInput} into Unix milliseconds. */
export function toUnixMs(time: TimeInput): number {
  if (typeof time === 'bigint') {
    return Number(time / NANOS_PER_MILLI);
  }
  if (time instanceof Date) {
    return time.getTime();
  }
  return Math.trunc(time);
}
