import type { SystemStyleObject } from '@chakra-ui/react';
import { createContext } from 'react';
import type {
  BackgroundColor,
  TextColor,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { resolveNodePalette, resolveTextColorToken } from './util/resolve_color_token.ts';

/**
 * A surface tinted with a `colorPalette`, following the roles of Chakra's
 * `Alert` and `Badge` recipes. `subtle` fills with `colorPalette.subtle` and
 * colors text `colorPalette.fg`; `solid` fills with `colorPalette.solid` and
 * colors text `colorPalette.contrast`.
 */
export interface TintedSurface {
  colorPalette: string;
  fill: 'subtle' | 'solid';
}

/**
 * The tinted surface that the subtree sits on, or `null` on an untinted
 * surface. `@element/button` takes its `primary` and `secondary` fills from
 * this palette instead of the brand and neutral fills.
 */
export const TintedSurfaceContext = createContext<TintedSurface | null>(null);

/**
 * CSS variable holding a color one step from the surface fill: darker in light
 * mode and lighter in dark mode on a `subtle` fill. A tinted surface draws its
 * border with it, and Markdown uses it as the code background.
 */
export const SURFACE_ACCENT_VAR = '--surface-accent';

function surfaceOf(color: Exclude<BackgroundColor, 'default'>): TintedSurface {
  return {
    colorPalette: resolveNodePalette(color),
    fill: color === 'inverted' ? 'solid' : 'subtle',
  };
}

/** One surface object per color, so the context value keeps its identity across renders. */
const SURFACES: Record<Exclude<BackgroundColor, 'default'>, TintedSurface> = {
  muted: surfaceOf('muted'),
  inverted: surfaceOf('inverted'),
  error: surfaceOf('error'),
  warning: surfaceOf('warning'),
  success: surfaceOf('success'),
  info: surfaceOf('info'),
};

/**
 * Maps a `background_color` to its tinted surface. `muted` is the gray
 * `subtle` surface and `inverted` the gray `solid` one. `default` and
 * `undefined` leave the surface untinted and return `null`.
 */
export function resolveTintedSurface(color: BackgroundColor | undefined): TintedSurface | null {
  if (color === undefined || color === 'default') {
    return null;
  }
  return SURFACES[color];
}

const FILL_STYLES: Record<TintedSurface['fill'], SystemStyleObject> = {
  subtle: {
    bg: 'colorPalette.subtle',
    color: 'colorPalette.fg',
    [SURFACE_ACCENT_VAR]: 'var(--chakra-colors-color-palette-muted)',
  },
  solid: {
    bg: 'colorPalette.solid',
    color: 'colorPalette.contrast',
    [SURFACE_ACCENT_VAR]:
      'color-mix(in srgb, var(--chakra-colors-color-palette-contrast) 20%, transparent)',
  },
};

/** An inset 1px border, which leaves the box size on the 4px grid. */
const BORDER_STYLES: SystemStyleObject = {
  boxShadow: `inset 0 0 0 1px var(${SURFACE_ACCENT_VAR})`,
};

/**
 * Styles for a container on `surface`, with an optional text `color` and an
 * optional border. An authored `color` replaces the surface's text color.
 */
export function surfaceStyles(
  surface: TintedSurface | null,
  { color, border }: { color?: TextColor; border?: boolean } = {},
): SystemStyleObject {
  const textColor = resolveTextColorToken(color);
  return {
    ...(surface !== null && {
      colorPalette: surface.colorPalette,
      ...FILL_STYLES[surface.fill],
      ...(border === true && BORDER_STYLES),
    }),
    ...(textColor !== undefined && { color: textColor }),
  };
}

/**
 * Styles for a container that paints its own neutral background, such as a
 * panel card, inside a possibly tinted one: default text color and no surface
 * accent. Pair it with a `null` {@link TintedSurfaceContext}.
 */
export const UNTINTED_SURFACE_STYLES: SystemStyleObject = {
  color: 'fg',
  [SURFACE_ACCENT_VAR]: 'initial',
};
