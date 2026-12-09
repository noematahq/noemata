import type { RollupEdges } from '@noemata/db/resources/resource_use.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { RollupRouteBounds } from './resources/rollup_eligibility.ts';
import type { RollupRangeBounds, RollupReadBounds } from './resources/rollup_read.ts';
import { WINDOW_END, WINDOW_START, windowPlaceholder } from './window_macro.ts';

/** The placeholder of the start of the whole buckets of a routed window that starts inside a bucket. */
const ROLLUP_COVERED_START = '_rollup_covered_start';
/** The placeholder of the end of the whole buckets of a routed window that ends inside a bucket. */
const ROLLUP_COVERED_END = '_rollup_covered_end';

const ROLLUP_BOUND = /^_rollup_covered_(?:start|end)(?:_\d+)?$/;

/** Whether `name` is the name of a placeholder of {@link rollupBoundNames}. */
export function isRollupBound(name: string): boolean {
  return ROLLUP_BOUND.test(name);
}

/**
 * The names of the placeholders that hold the whole buckets of one routed
 * level: {@link ROLLUP_COVERED_START} and {@link ROLLUP_COVERED_END}, followed
 * by `_<n>` for the `n`th routed level of a compile after the first.
 */
export class RollupBoundNames {
  readonly start: string;
  readonly end: string;

  /** The names of the routed level at `ordinal` in its compile. */
  constructor(ordinal: number) {
    const suffix = ordinal === 0 ? '' : `_${ordinal}`;
    this.start = `${ROLLUP_COVERED_START}${suffix}`;
    this.end = `${ROLLUP_COVERED_END}${suffix}`;
  }

  /** The names that a read with raw rows for the window ends `edges` reads besides the window. */
  read(edges: RollupEdges): readonly string[] {
    switch (edges) {
      case 'none':
        return NO_NAMES;
      case 'start':
        return [this.start];
      case 'end':
        return [this.end];
      case 'both':
        return [this.start, this.end];
    }
  }

  /**
   * The value of the bound placeholder `name` under `bounds`, the bounds
   * that a route choice wrote, or `undefined` for another name. Allocates
   * nothing.
   */
  value(name: string, bounds: RollupRouteBounds): number | undefined {
    if (name === this.start) {
      return bounds.coveredStart;
    }
    if (name === this.end) {
      return bounds.coveredEnd;
    }
    return undefined;
  }
}

const NO_NAMES: readonly string[] = [];

/**
 * The bounds of a rollup read with raw rows for the window ends `edges`. Each
 * bound is an `int64` placeholder that holds no value, so one read serves
 * every window of the route. The window bounds are the level's
 * `_window_start` and `_window_end`; the whole buckets start at `names.start`
 * for a window that starts inside a bucket and end at `names.end` for one
 * that ends inside a bucket, and at the window bound otherwise. A level
 * suffixes the window names as it suffixes its window placeholders; the
 * names of `names` are not suffixed.
 */
export function rollupReadBounds(
  build: QueryBuilder,
  edges: RollupEdges,
  names: RollupBoundNames,
): RollupReadBounds {
  const window = {
    start: windowPlaceholder(build, WINDOW_START),
    end: windowPlaceholder(build, WINDOW_END),
  };
  const startsRaw = edges === 'start' || edges === 'both';
  const endsRaw = edges === 'end' || edges === 'both';
  const coveredStart: QueryExpressionNode = startsRaw
    ? windowPlaceholder(build, names.start)
    : window.start;
  const coveredEnd: QueryExpressionNode = endsRaw
    ? windowPlaceholder(build, names.end)
    : window.end;
  const ranges: RollupRangeBounds[] = [];
  if (startsRaw) {
    ranges.push({ start: window.start, end: coveredStart });
  }
  if (endsRaw) {
    ranges.push({ start: coveredEnd, end: window.end });
  }
  return { window, covered: { start: coveredStart, end: coveredEnd }, edges: ranges };
}
