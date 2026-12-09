import type { Resolution } from '@noemata/std/resolution.ts';
import type {
  AbsoluteTimerange,
  TimerangeTransform,
  Timezone,
} from '@noemata/std/timerange/timerange_types.ts';
import { applyTimerangeTransform } from '@noemata/std/timerange/apply_timerange_transform.ts';
import { getBucketSize } from '@noemata/std/timerange/timerange_utils.ts';
import { shiftsByComparison, withComparison } from '@noemata/std/timerange/timerange_comparison.ts';
import { expandToBucketGrid } from '../time/expand_to_bucket_grid.ts';
import type { DBQueryContext } from './frame_runtime.ts';

/** The tag of a query level: a query expression's bare name, or a view table's `from` tag. */
export type QueryLevelTag = 'query' | 'unbound_query' | 'range_query' | 'timeseries_query';

/** The options a level carries, resolved to plain values. */
export interface QueryLevelOptions {
  resolution?: Resolution;
  transform?: TimerangeTransform;
  /** An `unbound_query` level's own window; ignored under the other tags. */
  window?: AbsoluteTimerange;
}

/** The context the level's enclosing scope supplies. */
export interface QueryLevelAmbient {
  timezone: Timezone;
  timerange?: AbsoluteTimerange;
  /** Whether the levels that read the ambient scope apply the filters of the statement's compile. */
  filtered?: boolean;
  /** The selected end of an ambient window already expanded to the bucket grid; kept by a level that takes that window. */
  selectedEnd?: number;
  /** Whether the level expands the window it ends up with to the bucket grid. */
  roundTimerange: boolean;
  /**
   * The transform of the enclosing level. A level without its own transform
   * renders with this one, so the level keeps the comparison when it is a
   * `previous_period` shift. Absent at the root level.
   */
  transform?: TimerangeTransform;
}

/**
 * Builds the query context for a tagged level. `query`, `range_query`, and
 * `timeseries_query` use the ambient window and filters. The latter two require
 * a window, and `timeseries_query` defaults to `high` resolution. An
 * `unbound_query` uses neither ambient window nor filters; it can specify its
 * own window. `transform` shifts or expands the selected window. When
 * `roundTimerange` is enabled, the window expands to the bucket grid and
 * `selectedEnd` preserves the pre-rounded end for window scalars. The bucket
 * interval uses the transformed window before rounding.
 */
export function queryLevelContext(
  tag: QueryLevelTag,
  options: QueryLevelOptions,
  ambient: QueryLevelAmbient,
): DBQueryContext {
  const context: DBQueryContext = { timezone: ambient.timezone };
  let window: AbsoluteTimerange | undefined;
  if (tag !== 'unbound_query') {
    window = ambient.timerange;
    if (ambient.selectedEnd !== undefined) {
      context.selectedEnd = ambient.selectedEnd;
    }
    if (ambient.filtered) {
      context.filtered = true;
    }
  } else {
    window = options.window;
  }
  if (window !== undefined) {
    // Only a `previous_period` shift reads the comparison offset, either the
    // level's own or the one it inherits. Other levels leave it off, so
    // changing the comparison doesn't change their context.
    context.timerange = withComparison(
      window,
      shiftsByComparison(options.transform ?? ambient.transform)
        ? ambient.timerange?.comparison
        : undefined,
    );
  }
  if (options.resolution !== undefined) {
    context.resolution = options.resolution;
  }
  if (options.transform !== undefined) {
    context.transform = options.transform;
  }
  if (context.timerange === undefined && (tag === 'range_query' || tag === 'timeseries_query')) {
    throw new Error(`@expr/${tag} requires TimerangeContext to be set, but no timerange was found`);
  }

  const selected = context.timerange;
  if (ambient.roundTimerange && selected !== undefined) {
    context.timerange = expandToBucketGrid(selected, ambient.timezone);
    if (context.timerange.end > selected.end) {
      context.selectedEnd = selected.end;
    }
  }
  if (tag === 'timeseries_query') {
    context.resolution = context.resolution ?? 'high';
  }
  return withBucketInterval(context, selected);
}

/**
 * Adds a bucket interval when the context has both a window and a resolution.
 * The interval uses the transformed window before rounding. This keeps a
 * `previous_period` series bucketed to the range its rows cover.
 */
function withBucketInterval(
  context: DBQueryContext,
  selected: AbsoluteTimerange | undefined,
): DBQueryContext {
  const { resolution, transform } = context;
  if (selected === undefined || resolution === undefined) {
    return context;
  }
  const effective = transform ? applyTimerangeTransform(selected, transform) : selected;
  return { ...context, interval: getBucketSize(effective.start, effective.end, resolution) };
}
