import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import type { TimerangeClock } from '../runtime/timerange_clock.ts';
import {
  createTimerangeEvaluation,
  TIMERANGE_CONTEXT_KEY,
  TIMERANGE_EVALUATION_CONTEXT_KEY,
} from '../runtime/timerange_context.ts';

/**
 * Window used when nothing in the route chain declares a `default_timerange`.
 * Exported so surfaces that *display* a route's effective window (the notebook
 * cell's time control) resolve the same fallback the engine seeds.
 */
export const BUILTIN_DEFAULT_WINDOW: TimeInterval = { value: -15, unit: 'minutes' };

/**
 * {@link BUILTIN_DEFAULT_WINDOW} as the seed's own input shape. Exported so a
 * surface that resolves a route's window without mounting a frame reaches for
 * the same fallback the seed applies.
 */
export const BUILTIN_DEFAULT_TIMERANGE: ExprTimerangeInput = { from: BUILTIN_DEFAULT_WINDOW };

/**
 * The URL-synced `_timerange` seed, with `defaultTimerange` (or the built-in
 * last-15-minutes window) as its initial value when the URL carries no window.
 *
 * Frames own this seed rather than the render host, so every routed frame —
 * and every Markdown file rendered inside one — gets a shareable, back-button
 * timerange with no host wiring. It stays a `Subject`, so a picker beneath it
 * keeps its setter.
 */
export function urlStateTimerange(defaultTimerange?: ExprTimerangeInput): Expression {
  return expr('@expr/url_state', {
    codec: 'timerange',
    defaults: expr('@expr/timerange', defaultTimerange ?? BUILTIN_DEFAULT_TIMERANGE),
  });
}

/**
 * The entries that open a timerange scope: the window itself, and the
 * {@link TimerangeEvaluation} recording when it was last refreshed.
 *
 * They are bound together because the second is only meaningful for the first —
 * a scope that inherits its window inherits the instant that window was
 * evaluated at, and every query beneath it resolves a relative bound the same
 * way.
 *
 * The evaluation entry comes first because the window reads it while compiling.
 * `@expr/timerange` and the `timerange` URL codec resolve relative bounds
 * against {@link TimerangeEvaluation.now}.
 *
 * @param clock The host's shared clock, when the engine has one.
 */
export function timerangeScopeEntries(
  window: Expression,
  clock?: TimerangeClock,
): Record<string, Expression> {
  return { ...timerangeEvaluationEntry(clock), [TIMERANGE_CONTEXT_KEY]: window };
}

/**
 * Just the evaluation half of {@link timerangeScopeEntries}, for a scope whose
 * window is authored rather than seeded.
 */
export function timerangeEvaluationEntry(clock?: TimerangeClock): Record<string, Expression> {
  return {
    [TIMERANGE_EVALUATION_CONTEXT_KEY]: expr('@expr/literal', createTimerangeEvaluation(clock)),
  };
}
