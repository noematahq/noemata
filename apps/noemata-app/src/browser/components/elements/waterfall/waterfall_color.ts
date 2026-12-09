import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  WaterfallColorChannel,
  WaterfallEvent,
  WaterfallEventColor,
} from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';
import { buildChannelColorScale } from '../util/channel_color_scale.ts';
import { contrastText } from '../util/contrast_text.ts';
import type { LegendEntry } from '../util/legend_strip.tsx';
import {
  resolveNodeCSSColor,
  resolveNodePalette,
  tokenToCSSVar,
} from '../util/resolve_color_token.ts';
import { resolveHeader } from './waterfall.ts';

/** Fill for a span with no colour of its own — the calm neutral, not a hue. */
const NEUTRAL_FILL = 'fg.muted';
/** {@link NEUTRAL_FILL} as a CSS variable, for the canvas that can't read a token. */
const NEUTRAL_FILL_CSS = tokenToCSSVar(NEUTRAL_FILL);
/** Ink over {@link NEUTRAL_FILL}: mid-toned, so `bg` reads on it in both themes. */
const NEUTRAL_INK = 'bg';

/** What the row draws a span's bar, or one phase within it, with. */
interface WaterfallBarColors {
  /**
   * Chakra `colorPalette` for the row, set only on the semantic-token path —
   * `fill` and `ink` are palette tokens then, and need the scope to resolve.
   */
  palette?: string;
  /** `bg` for the bar. */
  fill: string;
  /** Foreground for the duration label when it is drawn over the bar. */
  ink: string;
}

/** The bar a span with no colour of its own gets. */
const NEUTRAL_BAR: WaterfallBarColors = { fill: NEUTRAL_FILL, ink: NEUTRAL_INK };

/** The waterfall's resolved span colours, and the legend that keys them. */
export interface WaterfallColors {
  span: (color: WaterfallEventColor | undefined) => WaterfallBarColors;
  /** The fill for one phase drawn inside a bar (`WaterfallEventSegment.color`). */
  segment: (color: BackgroundColor) => WaterfallBarColors;
  /**
   * The same span fill as a concrete CSS value, for the minimap's canvas —
   * which has no Chakra cascade and so can resolve neither a semantic token
   * nor a `colorPalette` reference.
   */
  spanCanvasFill: (color: WaterfallEventColor | undefined) => string;
  /** Swatches for the `color` channel — empty when there is nothing to key on. */
  legend: LegendEntry[];
}

/** A semantic token keeps the palette treatment the in-app consumers already get. */
function tokenBar(token: BackgroundColor): WaterfallBarColors {
  // Shared service-map colouring: a status palette draws from `colorPalette.solid`,
  // neutral spans fall back to the calm `fg.muted` (gray's `.solid` is too loud).
  const palette = resolveNodePalette(token);
  return palette === 'gray'
    ? { ...NEUTRAL_BAR, palette }
    : { palette, fill: 'colorPalette.solid', ink: 'colorPalette.contrast' };
}

/** The `{ value }` reading of an event's colour, or `null` on the token/absent paths. */
function resolveValueColor(event: WaterfallEvent): unknown {
  const { color } = resolveHeader(event.header);
  return color !== undefined && 'value' in color ? color.value : null;
}

export interface BuildWaterfallColorsOptions {
  events: readonly WaterfallEvent[];
  channel: WaterfallColorChannel | undefined;
  colorMode: ColorMode;
}

/**
 * Resolve every colour the waterfall draws with, once per data change.
 *
 * Spans take one of two paths, fixed by the shape of their own colour: a
 * semantic `token` keeps the Chakra palette treatment (the debug panel's failed
 * queries), while a channel `value` goes through the authored `scales.color`.
 */
export function buildWaterfallColors({
  events,
  channel,
  colorMode,
}: BuildWaterfallColorsOptions): WaterfallColors {
  const scale =
    channel === undefined
      ? null
      : buildChannelColorScale({
          readings: events.map(resolveValueColor),
          kind: channel.kind,
          scale: channel.scale,
          format: channel.format,
          fallback: NEUTRAL_FILL,
          colorMode,
        });

  /** The scale's fill for a channel reading, or `null` when it has none. */
  const scaledFill = (color: WaterfallEventColor | undefined): string | null =>
    scale !== null && color !== undefined && 'value' in color ? scale.apply(color.value) : null;

  return {
    span: (color) => {
      if (color !== undefined && 'token' in color) {
        return tokenBar(color.token);
      }
      const fill = scaledFill(color);
      // A scale's colours are arbitrary, so the ink is measured against the
      // fill rather than assumed; one that can't be measured (a `{ palette }`
      // range resolves to a CSS variable) takes the knockout that reads on the
      // saturated fills those carry.
      return fill === null ? NEUTRAL_BAR : { fill, ink: contrastText(fill) ?? NEUTRAL_INK };
    },
    segment: tokenBar,
    // No ink here — the canvas draws no text, and measuring one per span is
    // the only O(n) cost on the minimap's redraw path.
    spanCanvasFill: (color) =>
      color !== undefined && 'token' in color
        ? resolveNodeCSSColor(color.token)
        : (scaledFill(color) ?? NEUTRAL_FILL_CSS),
    legend: scale?.legend ?? [],
  };
}
