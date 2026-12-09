import type {
  TextColor,
  BackgroundColor,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Maps a {@link TextColor} to a Chakra `fg.*` semantic token.
 * Returns `undefined` for `'default'` / `undefined` so the inherited
 * foreground color is used.
 */
export function resolveTextColorToken(color: TextColor | undefined): string | undefined {
  switch (color) {
    case undefined:
    case 'default':
      return undefined;
    case 'muted':
      return 'fg.muted';
    case 'inverted':
      return 'fg.inverted';
    case 'error':
      return 'fg.error';
    case 'warning':
      return 'fg.warning';
    case 'success':
      return 'fg.success';
  }
}

/**
 * Maps a {@link BackgroundColor} to a pair of Chakra `bg.*` / `fg.*`
 * semantic tokens suitable for solid-fill elements like badges.
 */
export function resolveBackgroundColorTokens(color: BackgroundColor): { bg: string; fg: string } {
  switch (color) {
    case 'default':
    default:
      return { bg: 'bg.subtle', fg: 'fg' };
    case 'muted':
      return { bg: 'bg.muted', fg: 'fg.muted' };
    case 'inverted':
      return { bg: 'bg.inverted', fg: 'fg.inverted' };
    case 'error':
      return { bg: 'bg.error', fg: 'fg.error' };
    case 'warning':
      return { bg: 'bg.warning', fg: 'fg.warning' };
    case 'success':
      return { bg: 'bg.success', fg: 'fg.success' };
    case 'info':
      return { bg: 'bg.info', fg: 'fg.info' };
  }
}

/**
 * Maps a {@link BackgroundColor} to a Chakra `colorPalette` name
 * for components that need solid/vibrant fills (e.g. Progress, Slider).
 */
export function resolveColorPalette(color: BackgroundColor): string | undefined {
  switch (color) {
    case 'default':
    case 'muted':
      return undefined;
    case 'inverted':
      return 'gray';
    case 'error':
      return 'red';
    case 'warning':
      return 'orange';
    case 'success':
      return 'green';
    case 'info':
      return 'blue';
  }
}

const ACCENT_SHADE = '500';

/**
 * Maps a {@link BackgroundColor} to a Chakra accent color token
 * for data-visualization elements (bars, stripes, color indicators).
 *
 * Derived from {@link resolveColorPalette}: palette colors use the
 * `.500` shade, while `default` (purple), `muted`, and `inverted`
 * have special-case tokens.
 */
function resolveAccentColorToken(color: BackgroundColor | undefined): string {
  switch (color) {
    case undefined:
    case 'default':
      return `purple.${ACCENT_SHADE}`;
    case 'muted':
      return 'fg.muted';
    case 'inverted':
      return 'fg';
    default: {
      const palette = resolveColorPalette(color);
      return palette ? `${palette}.${ACCENT_SHADE}` : `purple.${ACCENT_SHADE}`;
    }
  }
}

/**
 * Maps a {@link BackgroundColor} to a Chakra `colorPalette` name suitable
 * for surface-role styling (`colorPalette.subtle/emphasized/fg/solid`).
 *
 * Unlike {@link resolveColorPalette}, the neutral colors (`default`,
 * `muted`, `inverted`) resolve to `'gray'` rather than `undefined`, so a
 * node always has a concrete, theme-aware palette to draw its calm
 * surface from instead of a saturated accent fill.
 */
export function resolveNodePalette(color: BackgroundColor | undefined): string {
  return resolveColorPalette(color ?? 'default') ?? 'gray';
}

/** Converts a Chakra token to a `var(--chakra-colors-...)` CSS variable string. */
export function tokenToCSSVar(token: string): string {
  return `var(--chakra-colors-${token.replace(/\./g, '-')})`;
}

/**
 * Maps a {@link BackgroundColor} to a raw CSS variable string.
 * Required for Canvas 2D rendering which cannot interpret Chakra tokens.
 *
 * Derived from {@link resolveAccentColorToken} by converting the Chakra
 * token to its `var(--chakra-colors-...)` form.
 */
function resolveAccentCSSColor(color: BackgroundColor | undefined): string {
  return tokenToCSSVar(resolveAccentColorToken(color));
}

/**
 * Canvas-safe color matching {@link resolveNodePalette}'s surface roles:
 * colored palettes use their `solid` shade, neutral (`gray`) uses the calm
 * `fg.muted`. Returned as a `var(--chakra-colors-…)` string so Canvas 2D
 * (which can't read `colorPalette` tokens) can resolve it via a probe element.
 */
export function resolveNodeCSSColor(color: BackgroundColor | undefined): string {
  const palette = resolveNodePalette(color);
  return palette === 'gray' ? tokenToCSSVar('fg.muted') : tokenToCSSVar(`${palette}.solid`);
}

/**
 * Default graph-edge color, as a CSS variable. `fg.subtle` rather than a border
 * token: the border tokens sit near the panel (1.48:1 light, 1.81:1 dark), so
 * edges read as faint structure rather than as connections. This is a
 * mode-flipping token, which a literal `gray.700` is not — that value is
 * already what `border.emphasized` resolves to in dark mode, so it would
 * darken light mode alone.
 */
const DEFAULT_EDGE_COLOR = 'var(--chakra-colors-fg-subtle)';

/**
 * Resolves a graph edge's CSS stroke/marker color, falling back to
 * {@link DEFAULT_EDGE_COLOR} when the edge has no semantic color.
 */
export function resolveEdgeColor(color: BackgroundColor | undefined): string {
  return color ? resolveAccentCSSColor(color) : DEFAULT_EDGE_COLOR;
}
