import { interpolateRgbBasis } from 'd3-interpolate';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';

/**
 * d3's single-hue sequential schemes (`blues`, `oranges`, `reds`, `greens`)
 * interpolate from near-white to a dark saturated hue. In light mode low
 * values blend into a white panel; in dark mode the near-white low end is
 * highly visible against the dark background instead of fading into it.
 *
 * In dark mode, `applySchemeOverride` replaces the Plot `scheme` option with
 * an `interpolate` function (`(t: number) => string`) that ramps from the
 * dark panel background (#111111) to a bright saturated hue. In light mode a
 * continuous scale keeps d3's native interpolator, whose near-white low end
 * is the wanted behaviour there.
 *
 * A **bucketed** scale overrides in both modes: its lowest colour is the
 * quietest populated bucket rather than zero, so a ramp that starts at the
 * surface colour paints a cell with data to look like one without. Both ramps
 * therefore start {@link BUCKETED_FLOOR_DROP} stops in for those scales.
 */

/**
 * Dark-mode ramps: #111111 at the low end (blends into the dark panel), a
 * bright saturated hue at the high end. The stops are spaced to produce a
 * perceptually even ramp through `interpolateRgbBasis`. A bucketed scale
 * starts above that floor — see {@link BUCKETED_FLOOR_DROP}.
 */
const DARK_STOPS: Record<string, readonly string[]> = {
  blues: [
    '#111111',
    '#0d1926',
    '#0f2742',
    '#143d6b',
    '#1f5a9c',
    '#3478c2',
    '#5098de',
    '#72b8f0',
    '#9dd5ff',
  ],
  oranges: [
    '#111111',
    '#1c1308',
    '#2e200a',
    '#47340e',
    '#674d14',
    '#8d6a1e',
    '#b48a2c',
    '#d9aa3e',
    '#ffcc5c',
  ],
  reds: [
    '#111111',
    '#1c0f10',
    '#2e1418',
    '#4a1c24',
    '#6b2833',
    '#903846',
    '#b84e5c',
    '#dc6878',
    '#ff8899',
  ],
  greens: [
    '#111111',
    '#0d1910',
    '#0f271a',
    '#143d28',
    '#1f5a3c',
    '#347854',
    '#50986e',
    '#72b88c',
    '#9dd5af',
  ],
};

/**
 * Light-mode ramps — ColorBrewer's 9-class sequential values, which is what
 * d3's `scheme*` exposes and Plot uses for these names. Declared here (rather
 * than read from `d3-scale-chromatic`, which is not a dependency) so a
 * bucketed scale can start above their near-white low end.
 */
const LIGHT_STOPS: Record<string, readonly string[]> = {
  blues: [
    '#f7fbff',
    '#deebf7',
    '#c6dbef',
    '#9ecae1',
    '#6baed6',
    '#4292c6',
    '#2171b5',
    '#08519c',
    '#08306b',
  ],
  oranges: [
    '#fff5eb',
    '#fee6ce',
    '#fdd0a2',
    '#fdae6b',
    '#fd8d3c',
    '#f16913',
    '#d94801',
    '#a63603',
    '#7f2704',
  ],
  reds: [
    '#fff5f0',
    '#fee0d2',
    '#fcbba1',
    '#fc9272',
    '#fb6a4a',
    '#ef3b2c',
    '#cb181d',
    '#a50f15',
    '#67000d',
  ],
  greens: [
    '#f7fcf5',
    '#e5f5e0',
    '#c7e9c0',
    '#a1d99b',
    '#74c476',
    '#41ab5d',
    '#238b45',
    '#006d2c',
    '#00441b',
  ],
};

const interpolatorCache = new Map<string, (t: number) => string>();

/**
 * Scale types that bucket their domain, so the lowest colour is the quietest
 * *populated* bucket rather than zero. A `#111111` floor would paint it the
 * panel colour, making a cell with data indistinguishable from an empty one.
 */
const BUCKETED_SCALE_TYPES = new Set(['quantile', 'quantize', 'threshold']);

/**
 * Stops dropped from the bottom of a ramp for a bucketed scale. Three is the
 * smallest drop that separates the lowest bucket from the surface behind it
 * while keeping the steps between buckets even: against the panel it goes
 * 1.00:1 → 1.72:1 in dark mode, and against `bg.muted` (the colour an empty
 * cell takes) 1.06:1 → 1.59:1 in light.
 */
const BUCKETED_FLOOR_DROP = 3;

/**
 * Return the interpolator to use in place of a named scheme, or `undefined`
 * to leave the scheme for Plot to resolve.
 *
 * Dark mode always overrides, so the ramp runs from the dark panel rather than
 * d3's near-white low end. Light mode overrides only for a bucketed scale,
 * where the lowest colour carries data and must not read as the empty surface;
 * a continuous scale there keeps d3's own interpolator.
 */
export function schemeInterpolator(
  scheme: string,
  colorMode: ColorMode,
  scaleType?: string,
): ((t: number) => string) | undefined {
  const bucketed = scaleType !== undefined && BUCKETED_SCALE_TYPES.has(scaleType);
  if (colorMode !== 'dark' && !bucketed) {
    return undefined;
  }
  const stops = colorMode === 'dark' ? DARK_STOPS[scheme] : LIGHT_STOPS[scheme];
  if (stops === undefined) {
    return undefined;
  }
  const cacheKey = `${scheme}:${colorMode}${bucketed ? ':bucketed' : ''}`;
  let interpolator = interpolatorCache.get(cacheKey);
  if (interpolator === undefined) {
    const ramp = bucketed ? stops.slice(BUCKETED_FLOOR_DROP) : stops;
    interpolator = interpolateRgbBasis(ramp as string[]);
    interpolatorCache.set(cacheKey, interpolator);
  }
  return interpolator;
}

/**
 * If the mode is dark and the options contain a `scheme` with a dark-mode
 * override, replace the scheme with the corresponding `interpolate` function.
 * Mutates and returns the options object. In light mode or for unrecognized
 * schemes, the options pass through unchanged.
 */
export function applySchemeOverride(
  options: Record<string, unknown>,
  colorMode: ColorMode,
): Record<string, unknown> {
  const scheme = options.scheme;
  if (typeof scheme !== 'string') {
    return options;
  }
  const scaleType = typeof options.type === 'string' ? options.type : undefined;
  const interpolator = schemeInterpolator(scheme, colorMode, scaleType);
  if (interpolator === undefined) {
    return options;
  }
  delete options.scheme;
  options.interpolate = interpolator;
  return options;
}
