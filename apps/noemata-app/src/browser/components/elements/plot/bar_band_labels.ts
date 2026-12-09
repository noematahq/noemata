import * as Plot from '@observablehq/plot';
import type { PlotBarLabelPlacement } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import { pickInk, type ContrastInks } from '../util/contrast_text.ts';
import { outerFillOf, type BarBand, type MarkBarBands } from './bar_bands.ts';
import { rangeBounds } from './plot_axis_range.ts';
import { PLOT_FONT_SIZE } from './plot_text_metrics.ts';

/**
 * Draws a band axis's tick labels on the bars themselves — what
 * `scales.y.axis: "bars"` asks for. Horizontal bars only: a `bar_x`'s
 * categories are what would otherwise eat the left margin.
 *
 * Where a label goes is a fact about pixels, so it is decided from the
 * materialized scales inside Plot's `initializer` hook — the same seam the
 * `dodge` transform uses. Each placement is its own `Plot.text` mark (anchor,
 * offset and ink are per-mark constants in Plot), and every mark's initializer
 * narrows its own index to the bands that resolved to it, so the whole thing
 * renders in one pass. The bands themselves come from `bar_bands.ts`, shared
 * with the hover readout.
 */

/** px between a bar's value end and its label, inside or out. */
const LABEL_PADDING = 6;

/**
 * Width of the halo drawn behind a label, in px. Plot's text mark paints its
 * stroke first (`paint-order: stroke`), so this reads as an outline around the
 * glyphs rather than over them — enough to lift the text off a mid-tone fill,
 * and to knock a gridline out from behind a label sitting beside its bar.
 */
const LABEL_HALO_WIDTH = 2;

/** …and softly, so it reads as the text lifting off the fill, not as an outline. */
const LABEL_HALO_OPACITY = 0.55;

export interface BandLabelContext {
  /** Which side of its bar a label prefers; the fallback is the other side. */
  placement: PlotBarLabelPlacement;
  inks: ContrastInks;
  /** Width in px of `text` at the plot's font. */
  measureText: (text: string) => number;
  /**
   * Resolves a CSS colour that may reference a custom property to a concrete
   * value, or `null` when it can't be resolved. Used only to compare luminance
   * when choosing an ink: Plot accepts a `var(…)` colour as-is, so the inks
   * themselves stay theme tokens.
   */
  resolveColor: (color: string) => string | null;
}

/** The geometry a placement is decided against, read off the materialized plot. */
export interface BandLabelGeometry {
  /** The value (x) scale, for turning a band's total into a pixel. */
  value: Plot.Scale;
  /** The colour scale, for the fill a band's outermost bar carries. */
  color?: Plot.Scale;
}

/** Where one band's label lands. */
export interface BandLabelPlacement {
  /** Whether the text fits within the bar, and so is drawn on it. */
  inside: boolean;
  /**
   * Whether the bar's end lies right of the value origin. With `inside` it
   * decides which way the label is displaced from that end: inwards is back
   * towards the origin.
   */
  endsPastOrigin: boolean;
  /**
   * Whether the label is knocked out of its bar — drawn in the page background
   * over a foreground halo, rather than the other way round. Only an inside
   * label can be: one beside a bar always takes the foreground.
   */
  knockout: boolean;
}

/**
 * Place one band's label against the geometry the plot resolved to: its
 * preferred side, unless that side is too short for the text — within the bar
 * for `prefer_inside`, or between the bar's end and the frame for
 * `prefer_outside`.
 */
export function placeBandLabel(
  band: BarBand,
  constantFill: string | null,
  geometry: BandLabelGeometry,
  context: BandLabelContext,
): BandLabelPlacement | null {
  const origin = Number(geometry.value.apply(0));
  const end = Number(geometry.value.apply(band.total));
  if (!Number.isFinite(origin) || !Number.isFinite(end)) {
    return null;
  }
  const needed = context.measureText(band.text) + 2 * LABEL_PADDING;
  const inside =
    context.placement === 'prefer_inside'
      ? Math.abs(end - origin) >= needed
      : beyondBarPixels(geometry.value, origin, end) < needed;
  return {
    inside,
    endsPastOrigin: end >= origin,
    knockout:
      inside &&
      pickInk(barFillOf(band, constantFill, geometry), context.inks, context.resolveColor) ===
        context.inks.bg,
  };
}

/**
 * The colour the bar under a label renders as. A column fill names a category,
 * so the colour is the scale's answer; a bar with no colour channel carries the
 * mark's own constant instead.
 */
function barFillOf(
  band: BarBand,
  constantFill: string | null,
  geometry: BandLabelGeometry,
): string | null {
  const outer = outerFillOf(band);
  return outer === null || outer === undefined ? constantFill : scaledColor(geometry.color, outer);
}

/**
 * The room between a bar's value end and the frame edge it runs towards — what
 * an outside label has to fit into.
 */
function beyondBarPixels(scale: Plot.Scale, origin: number, end: number): number {
  const [lo, hi] = rangeBounds(scale);
  return end >= origin ? hi - end : end - lo;
}

/** The colour a scale maps `value` to, when both are there to be read. */
function scaledColor(scale: Plot.Scale | undefined, value: unknown): string | null {
  if (scale === undefined || value === undefined || value === null) {
    return null;
  }
  const color = scale.apply(value);
  return typeof color === 'string' ? color : null;
}

/**
 * The placements a label can resolve to, as the marks that draw them. Anchor,
 * offset and ink are per-mark constants in Plot, so each combination is its own
 * mark and the initializer decides which bands land in it. `inwards` is towards
 * the origin — the lower pixel when the bar ends past it, the higher one when
 * it runs the other way.
 */
const LABEL_SLOTS = [
  { inwards: true, knockout: true },
  { inwards: true, knockout: false },
  { inwards: false, knockout: true },
  { inwards: false, knockout: false },
] as const;

/** The slot a placement belongs to, as an index into {@link LABEL_SLOTS}. */
function slotIndexOf(placement: BandLabelPlacement): number {
  return (placement.inside === placement.endsPastOrigin ? 0 : 2) + (placement.knockout ? 0 : 1);
}

/**
 * The `Plot.text` marks for every horizontal bar carrying its band's labels.
 * Each mark's `initializer` reads the materialized scales — the geometry a
 * placement depends on — and narrows the mark's index to the bands that
 * resolved to its slot, so no second render pass is needed.
 */
export function buildBandLabelMarks(
  perMark: MarkBarBands[],
  context: BandLabelContext,
): Plot.Markish[] {
  return perMark.flatMap(({ bands, constantFill }) => {
    if (bands.length === 0) {
      return [];
    }
    const faceted = { fx: bands[0].fx !== undefined, fy: bands[0].fy !== undefined };
    // One plan per render, shared by the slots: the first initializer to run
    // resolves each band to its slot, the rest read the answer back.
    let slots: (number | null)[] | null = null;
    const plan = (geometry: BandLabelGeometry) =>
      (slots ??= bands.map((band) => {
        const placed = placeBandLabel(band, constantFill, geometry, context);
        return placed === null ? null : slotIndexOf(placed);
      }));

    return LABEL_SLOTS.map((slot, slotIndex) =>
      Plot.text(bands, {
        x: 'total',
        y: 'band',
        text: 'text',
        ...(faceted.fx && { fx: 'fx' }),
        ...(faceted.fy && { fy: 'fy' }),
        fill: slot.knockout ? context.inks.bg : context.inks.fg,
        stroke: slot.knockout ? context.inks.fg : context.inks.bg,
        strokeWidth: LABEL_HALO_WIDTH,
        strokeOpacity: LABEL_HALO_OPACITY,
        fontSize: PLOT_FONT_SIZE,
        textAnchor: slot.inwards ? 'end' : 'start',
        dx: slot.inwards ? -LABEL_PADDING : LABEL_PADDING,
        initializer(data, facets, _channels, scales) {
          const value = scales.scales.x;
          if (!value) {
            return { data, facets: facets.map(() => []) };
          }
          const resolved = plan({
            value,
            ...(scales.scales.color && { color: scales.scales.color }),
          });
          return {
            data,
            facets: facets.map((index) => index.filter((i) => resolved[i] === slotIndex)),
          };
        },
      }),
    );
  });
}
