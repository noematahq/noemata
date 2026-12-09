import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { ContextKeyLike } from './context/context_key.ts';
import type { TimerangeClock } from './timerange_clock.ts';

/**
 * Context key for the active timerange. Expression instances
 * (e.g. `@expr/autocomplete`) read this to scope queries to a
 * time window.
 *
 * This is a plain string key (`'_timerange'`) so it can be set via
 * `@block/context` extend maps. Typed as `ContextKeyLike<AbsoluteTimerange>`
 * for type safety at lookup sites.
 *
 * Typically set by `@block/timerange` or injected by the host
 * application via `@block/context`.
 */
export const TIMERANGE_CONTEXT_KEY = '_timerange';
/** @alias */
export const TimerangeContext: ContextKeyLike<Timerange> = TIMERANGE_CONTEXT_KEY;

/**
 * The instant used to resolve relative time bounds in the scope, including
 * `@expr/unbound_query` bounds such as `now-7d`. Keeping the instant with the
 * scope gives panels with the same window identical query bounds, including
 * after a block unmounts and remounts.
 */
export interface TimerangeEvaluation {
  /** Current instant for resolving relative bounds. */
  readonly now: number;
  /** Re-stamps {@link now} with the current time. */
  invalidate(): void;
}

/**
 * @param clock Optional shared clock. The evaluation starts at the clock's
 *   instant and `invalidate()` sets the clock to the current time. Without a
 *   clock, the evaluation uses the current time.
 */
export function createTimerangeEvaluation(clock?: TimerangeClock): TimerangeEvaluation {
  return new ClockTimerangeEvaluation(clock);
}

class ClockTimerangeEvaluation implements TimerangeEvaluation {
  readonly #clock: TimerangeClock | undefined;
  #now: number;

  constructor(clock: TimerangeClock | undefined) {
    this.#clock = clock;
    this.#now = clock ? clock.read() : Date.now();
  }

  get now(): number {
    return this.#now;
  }

  invalidate(): void {
    this.#now = this.#clock ? this.#clock.restamp() : Date.now();
  }
}

/**
 * Context key for {@link TimerangeEvaluation}. A plain string key, like
 * {@link TIMERANGE_CONTEXT_KEY}, so `@block/context` can extend it; bound
 * beside the window whose scope it belongs to.
 */
export const TIMERANGE_EVALUATION_CONTEXT_KEY = '_timerange_evaluation';
/** @alias */
export const TimerangeEvaluationContext: ContextKeyLike<TimerangeEvaluation> =
  TIMERANGE_EVALUATION_CONTEXT_KEY;
