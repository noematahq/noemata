import type * as Plot from '@observablehq/plot';
import { barBandKey, type BarBand, type BarSegment, type MarkBarBands } from './bar_bands.ts';
import { axisBands, rangeBounds, spanAt, type AxisBand } from './plot_axis_range.ts';

/**
 * Resolves a pointer position to the bar it is over, for the hover readout on a
 * categorical `bar_x`. Pure pixel arithmetic against the plot's materialized
 * scales — the same geometry `bar_band_labels.ts` places labels with — so the
 * overlay above it stays a thin event wrapper.
 */

/** The materialized scales a bar chart's pixels are read from. */
export interface BarScales {
  /** The value axis — `x` for a horizontal bar. */
  value: Plot.Scale;
  /** The band axis — `y`. */
  band: Plot.Scale;
  /** Facet bands, when the chart is faceted on that axis. */
  fx?: Plot.Scale;
  fy?: Plot.Scale;
}

/**
 * The pixel geometry a hit-test reads, derived once per render — the scales only
 * change when the SVG is rebuilt, while this is consulted at pointer-move
 * frequency.
 */
export interface BarGeometry {
  value: Plot.Scale;
  /** One facet's frame: the extent the value and band scales share. */
  frame: { left: number; right: number; top: number; bottom: number };
  /** The band axis's slots within that frame, in domain order. */
  slots: AxisBand[];
  /** Facet columns / rows in the whole chart's pixels; empty when not faceted that way. */
  columns: AxisBand[];
  rows: AxisBand[];
}

/** What the pointer is over. */
export interface BarHit {
  band: BarBand;
  /** The mark the band was drawn by, for its colour and value-column constants. */
  mark: MarkBarBands;
  /** The stack segment under the pointer, or `null` past the end of the bar. */
  segment: BarSegment | null;
}

/** Every band of a chart, keyed for lookup and paired with the mark that drew it. */
export type BarBandIndex = Map<string, { band: BarBand; mark: MarkBarBands }>;

/**
 * Index a chart's bands by identity. Two bar marks drawing the same band in the
 * same facet overlap on screen, so the first one wins — Plot stacks within a
 * mark, not across them, and there is no third bar to read out.
 */
export function indexBarBands(perMark: readonly MarkBarBands[]): BarBandIndex {
  const index: BarBandIndex = new Map();
  for (const mark of perMark) {
    for (const band of mark.bands) {
      const key = barBandKey(band.fx, band.fy, band.band);
      if (!index.has(key)) {
        index.set(key, { band, mark });
      }
    }
  }
  return index;
}

export function buildBarGeometry(scales: BarScales): BarGeometry {
  const [left, right] = rangeBounds(scales.value);
  const [top, bottom] = rangeBounds(scales.band);
  const columns = scales.fx ? axisBands(scales.fx) : [];
  const rows = scales.fy ? axisBands(scales.fy) : [];
  return {
    value: scales.value,
    frame: { left, right, top, bottom },
    slots: axisBands(scales.band),
    columns,
    rows,
  };
}

/**
 * The pixels a facet's marks are displaced by. Plot draws each facet in a group
 * translated by `fx(value) - marginLeft` (and the same on `fy`), where the
 * margin is where the shared inner scale's own range starts — under faceting
 * that range spans one facet, not the chart.
 */
function facetOffset(
  facets: readonly AxisBand[],
  frameStart: number,
  px: number,
): { offset: number; value: unknown } {
  if (facets.length === 0) {
    return { offset: 0, value: undefined };
  }
  const facet = spanAt(facets, px);
  return facet === null
    ? { offset: 0, value: undefined }
    : { offset: facet.start - frameStart, value: facet.value };
}

/** A segment's extent on the value axis, in the frame's own pixels. */
function segmentSpan(
  scale: Plot.Scale,
  segment: BarSegment,
): { start: number; end: number } | null {
  const a = Number(scale.apply(segment.start));
  const b = Number(scale.apply(segment.end));
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return null;
  }
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/**
 * The bar under `(px, py)`, in the overlay's pixels, or `null` when the pointer
 * is outside the plot frame or over a band no mark drew.
 *
 * A hit is the whole **band row**, not just the drawn bar: a bar can be a couple
 * of pixels long (or absent from a facet entirely), and hunting for it with the
 * pointer would make the readout unusable. The `segment` narrows that to the
 * stack segment the pointer is actually on, and is `null` past the bar's end.
 */
export function hitTestBars(
  index: BarBandIndex,
  geometry: BarGeometry,
  px: number,
  py: number,
): BarHit | null {
  const { frame } = geometry;
  const column = facetOffset(geometry.columns, frame.left, px);
  const row = facetOffset(geometry.rows, frame.top, py);
  const localX = px - column.offset;
  const localY = py - row.offset;
  if (localX < frame.left || localX > frame.right || localY < frame.top || localY > frame.bottom) {
    return null;
  }
  const slot = spanAt(geometry.slots, localY);
  if (slot === null) {
    return null;
  }
  const found = index.get(barBandKey(column.value, row.value, slot.value));
  if (found === undefined) {
    return null;
  }
  for (const segment of found.band.segments) {
    const span = segmentSpan(geometry.value, segment);
    if (span !== null && localX >= span.start && localX <= span.end) {
      return { ...found, segment };
    }
  }
  return { ...found, segment: null };
}
