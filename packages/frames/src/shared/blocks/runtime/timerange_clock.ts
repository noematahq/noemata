import { of } from 'rxjs';
import type { Context } from './context/context.ts';
import { createContextKey } from './context/context_key.ts';

/**
 * The shared instant used to resolve relative bounds in timerange scopes.
 * Engines given the same clock resolve bounds such as `now-24h` to the same
 * milliseconds, allowing shared queries to compile with identical SQL.
 */
export interface TimerangeClock {
  /** The shared instant. The first read stamps it with the current time. */
  read(): number;
  /** Stamps the shared instant with the current time and returns it. */
  restamp(): number;
}

export function createTimerangeClock(): TimerangeClock {
  let now: number | undefined;
  return {
    read() {
      now ??= Date.now();
      return now;
    },
    restamp() {
      now = Date.now();
      return now;
    },
  };
}

/**
 * Context key for the {@link TimerangeClock}.
 *
 * The app seeds one clock on every engine it creates. Headless renders and
 * workflow runs leave the key unset, and each of their timerange scopes reads
 * the current time when it opens.
 *
 * The key uses identity and is seeded at the engine root, outside
 * `@block/context` extend maps.
 */
export const TimerangeClockContext = createContextKey<TimerangeClock>('TimerangeClock');

/**
 * Seed {@link TimerangeClockContext} on an engine's root context. Seed it
 * before the first render: the root's `TimerangeEvaluation` reads the clock
 * when it is first used.
 */
export function seedTimerangeClock(rootContext: Context, clock: TimerangeClock): void {
  rootContext.set(TimerangeClockContext, of(clock));
}
