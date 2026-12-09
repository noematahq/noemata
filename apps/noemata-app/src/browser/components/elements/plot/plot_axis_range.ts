import type * as Plot from '@observablehq/plot';
import type { ValueRange } from '@noemata/frames/shared/blocks/runtime/range_filter.ts';

/** A pixel interval on an axis — a band's slot, a heatmap column's extent. */
export interface PixelSpan {
  /** Leading pixel edge (top for a y axis, left for an x axis). */
  start: number;
  /** Trailing pixel edge. */
  end: number;
}

/** One band of a discrete axis: its domain value and the pixels it occupies. */
export interface AxisBand extends PixelSpan {
  value: unknown;
}

/** Whether a materialized scale places values in discrete slots rather than continuously. */
export function isDiscreteScale(scale: Plot.Scale): boolean {
  return scale.type === 'band' || scale.type === 'point';
}

/** A scale value as a number — a Date as unix ms, anything else coerced. */
export function toNumber(value: unknown): number {
  return value instanceof Date ? value.getTime() : Number(value);
}

/** A scale's pixel extent as `[lo, hi]`, whichever way its range runs. */
export function rangeBounds(scale: Plot.Scale): [number, number] {
  const range = (scale.range ?? []) as number[];
  const a = range[0] ?? 0;
  const b = range[range.length - 1] ?? 0;
  return [Math.min(a, b), Math.max(a, b)];
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(Math.max(value, lo), hi);
}

/** A pixel clamped into the scale's own extent; unchanged when it has none. */
function clampToScale(scale: Plot.Scale, px: number): number {
  const range = (scale.range ?? []) as number[];
  if (range.length === 0) {
    return px;
  }
  const [lo, hi] = rangeBounds(scale);
  return clamp(px, lo, hi);
}

/**
 * The smallest declared edge above `value`, or `null` when it is the last one —
 * the open top of a bucket grid. `edges` need not be sorted.
 */
function nextEdgeAbove(edges: readonly number[], value: number): number | null {
  let next: number | null = null;
  for (const edge of edges) {
    if (edge > value && (next === null || edge < next)) {
      next = edge;
    }
  }
  return next;
}

/**
 * Every band of a discrete axis with its pixel span, in domain order. A *band*
 * scale's `apply` returns the slot's leading edge, a *point* scale's its centre
 * — so the span is anchored differently for each. Empty for a continuous scale.
 */
export function axisBands(scale: Plot.Scale): AxisBand[] {
  if (!isDiscreteScale(scale) || !scale.domain) {
    return [];
  }
  const width = scale.bandwidth ?? scale.step ?? 0;
  const leading = scale.type === 'point' ? -width / 2 : 0;
  return Array.from(scale.domain, (value) => {
    const start = Number(scale.apply(value)) + leading;
    return { value, start, end: start + width };
  });
}

/**
 * The span containing `px`, or the nearest one when the pixel falls in a gap
 * (band padding) or outside the axis — a drag that runs past the plot's edge
 * still selects the band it stopped over. `null` for an axis with no spans.
 *
 * Takes the spans rather than the scale so callers hit-test against one
 * memoized array: this runs at pointer-move frequency on every chart in scope.
 */
export function spanAt<T extends PixelSpan>(spans: readonly T[], px: number): T | null {
  let nearest: T | null = null;
  let best = Infinity;
  for (const span of spans) {
    if (px >= span.start && px < span.end) {
      return span;
    }
    const distance = px < span.start ? span.start - px : px - span.end;
    if (distance < best) {
      best = distance;
      nearest = span;
    }
  }
  return nearest;
}

/**
 * The bands a pixel interval covers, in domain order. Inclusive at both ends —
 * a drag of zero height still picks the band it sits on, which is what makes a
 * horizontal drag across a heatmap select that row.
 */
export function bandsInRange(bands: readonly AxisBand[], pxA: number, pxB: number): AxisBand[] {
  const low = Math.min(pxA, pxB);
  const high = Math.max(pxA, pxB);
  const covered = bands.filter((band) => band.end > low && band.start < high);
  if (covered.length > 0) {
    return covered;
  }
  // The interval fell entirely inside one band's padding (or off the axis):
  // both endpoints resolve to the nearest band, which is the one selected.
  const nearest = spanAt(bands, (low + high) / 2);
  return nearest ? [nearest] : [];
}

/**
 * Resolve a drag between two pixels on one axis to a range in data space, or
 * `null` when the axis can't express one (non-numeric bands — that's the
 * future `categories` `IN` brush — or a continuous scale with no `invert`).
 *
 * `bucketEdges` are the axis's authored numeric domain, which declares that its
 * bands are bucket *lower bounds* (a `roundDown(…)` grid): the range then runs
 * from the first selected band up to the next edge above the last, exclusive,
 * and the top band is unbounded. Without them the bands are plain values, so
 * the range is closed on both ends.
 */
export function resolveAxisRange(
  scale: Plot.Scale,
  pxA: number,
  pxB: number,
  bucketEdges?: readonly number[],
): ValueRange | null {
  if (isDiscreteScale(scale)) {
    const values = bandsInRange(axisBands(scale), pxA, pxB).map((band) => toNumber(band.value));
    if (values.length === 0 || values.some((value) => !Number.isFinite(value))) {
      return null;
    }
    const start = Math.min(...values);
    const last = Math.max(...values);
    if (bucketEdges && bucketEdges.length > 0) {
      return { start, end: nextEdgeAbove(bucketEdges, last), endInclusive: false };
    }
    return { start, end: last, endInclusive: true };
  }

  if (!scale.invert) {
    return null;
  }
  // Clamp to the axis first: a drag that runs past the plot's edge selects up to
  // the edge, where `invert` would happily extrapolate past the domain.
  const a = toNumber(scale.invert(clampToScale(scale, pxA)));
  const b = toNumber(scale.invert(clampToScale(scale, pxB)));
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return null;
  }
  return { start: Math.min(a, b), end: Math.max(a, b), endInclusive: true };
}

/**
 * The bucket a band opens, as `[lower, upper)` — `upper` is `null` for the top
 * band of an open-ended grid. `null` when the band isn't part of the grid (or
 * there is no grid), leaving the caller to label it by value.
 */
export function bandBucket(
  band: unknown,
  bucketEdges: readonly number[] | undefined,
): { lower: number; upper: number | null } | null {
  if (!bucketEdges || bucketEdges.length === 0) {
    return null;
  }
  const lower = toNumber(band);
  if (!Number.isFinite(lower) || !bucketEdges.includes(lower)) {
    return null;
  }
  return { lower, upper: nextEdgeAbove(bucketEdges, lower) };
}
