import { sleep } from '@noemata/std/abort.ts';
import { type DurationInput, durationToMs } from './duration.ts';
import { TickStream } from './tick_stream.ts';

interface LiveOptions {
  tickEvery: DurationInput;
  /** Abort signal to terminate the live stream. */
  signal?: AbortSignal;
}

/** Emits timestamps at `tickEvery` intervals until `signal` aborts. The first timestamp follows one interval. */
export function live(options: LiveOptions): TickStream {
  const intervalMs = durationToMs(options.tickEvery);
  if (intervalMs <= 0) {
    throw new Error(`tickEvery must be > 0 (got ${intervalMs}ms)`);
  }
  return new TickStream(() => liveTicks(intervalMs, options.signal));
}

async function* liveTicks(intervalMs: number, signal?: AbortSignal): AsyncIterable<number> {
  while (!signal?.aborted) {
    // An abort wakes the sleep early; the loop condition is what ends it.
    await sleep(intervalMs, signal ?? null).catch(() => {});
    if (signal?.aborted) {
      return;
    }
    yield Date.now();
  }
}
