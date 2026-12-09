import { type TimeInput, toUnixMs } from '../otlp/time.ts';
import { type DurationInput, durationToMs } from './duration.ts';
import { TickStream } from './tick_stream.ts';

interface Timerange {
  /** Bind an interval (the spacing between ticks) and return a TickStream. */
  interval(d: DurationInput): TickStream;
}

/** Emits timestamps from `start` (inclusive) to `end` (exclusive) at the chosen interval. */
export function timerange(start: TimeInput, end: TimeInput): Timerange {
  const startMs = toUnixMs(start);
  const endMs = toUnixMs(end);
  return {
    interval(d) {
      const intervalMs = durationToMs(d);
      if (intervalMs <= 0) {
        throw new Error(`Interval must be > 0 (got ${intervalMs}ms)`);
      }
      return new TickStream(() => boundedTicks(startMs, endMs, intervalMs));
    },
  };
}

async function* boundedTicks(
  start: number,
  end: number,
  intervalMs: number,
): AsyncIterable<number> {
  for (let t = start; t < end; t += intervalMs) {
    yield t;
  }
}
