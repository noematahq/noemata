import type {
  QueryExpressionNode,
  QueryMacroNode,
  QueryPlaceholderNode,
  QueryRenderContext,
  QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { applyTimerangeTransform } from '@noemata/std/timerange/apply_timerange_transform.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import { TIME_END, TIME_GRAIN, TIME_RANGE, TIME_START } from './frame_runtime.ts';

/** The placeholder names of the bounds of a window predicate. */
export const WINDOW_START = '_window_start';
export const WINDOW_END = '_window_end';

/** The names of the window values a query binds as parameters, before any level suffix. */
const WINDOW_VALUE_NAMES = [
  TIME_START,
  TIME_END,
  TIME_RANGE,
  TIME_GRAIN,
  WINDOW_START,
  WINDOW_END,
] as const;

const WINDOW_PARAMETER = new RegExp(`^(?:${WINDOW_VALUE_NAMES.join('|')})(?:_\\d+)?$`);

/**
 * Whether `name` is the parameter name of a window value, with or without
 * the suffix of a nested level (see {@link windowParameterName}).
 */
export function isWindowParameter(name: string): boolean {
  return WINDOW_PARAMETER.test(name);
}

/** The parameter name of the window value `name` in a level whose placeholder names end in `suffix`. */
export function windowParameterName(name: string, suffix: string): string {
  return `${name}${suffix}`;
}

/**
 * Returns the time range of `context` after its transform, or `undefined`
 * when the context has no time range.
 */
export function effectiveTimerange(context: QueryRenderContext): AbsoluteTimerange | undefined {
  if (!context.timerange) {
    return undefined;
  }
  return context.transform
    ? applyTimerangeTransform(context.timerange, context.transform)
    : context.timerange;
}

/**
 * A `timerange` macro that limits `source` to `[window.start, window.end)`.
 * The bounds are `int64` parameters that hold the values of the window. Each
 * takes a position of the statement that renders it, so the predicate
 * renders the same text for every window, and a query that holds several
 * windows binds each value at a position of its own.
 */
export function windowMacro(
  source: QueryExpressionNode,
  window: AbsoluteTimerange,
): QueryMacroNode {
  return q.uncached.timerange(
    source,
    q.uncached.param(WINDOW_START, window.start, 'int64'),
    q.uncached.param(WINDOW_END, window.end, 'int64'),
  );
}

/**
 * A placeholder for the `int64` window value `name`, which holds no value:
 * the query binds the value as the parameter `name`. It is the node a view's
 * own `{name:Int64}` text parses to when the view binds the value. `build`
 * are the builders of the view or the relation whose level reads the value.
 */
export function windowPlaceholder(build: QueryBuilder, name: string): QueryPlaceholderNode {
  return build.placeholder(name, 'int64');
}

/**
 * A `timerange` macro that limits `source` to the window whose bounds the
 * query binds as the `_window_start` and `_window_end` parameters, under the
 * names the level that reads it gives them (`LevelParameters`). The predicate
 * holds no window value, so one tree serves every window of every level.
 * `build` are the builders of the relation that declares `source`.
 */
export function windowPlaceholderMacro(
  build: QueryBuilder,
  source: QueryExpressionNode,
): QueryMacroNode {
  return build.timerange(
    source,
    windowPlaceholder(build, WINDOW_START),
    windowPlaceholder(build, WINDOW_END),
  );
}
