import type { SystemStyleObject } from '@chakra-ui/react';

/** Returns a color override for {@link LINK_STYLE}, including its underline. */
export function linkColorStyle(color: string): SystemStyleObject {
  return { '--link-color': `colors.${color}` };
}

const underline = (color: string) => `inset 0 -1px 0 ${color}`;

/**
 * Hides the resting underline of {@link LINK_STYLE} links in the subtree. The
 * hover and active underlines still show. A panel that paints its own surface
 * sets it, so links on a panel are marked by color alone.
 */
export const HIDE_LINK_REST_UNDERLINE = {
  '--link-rest-underline': 'transparent',
} as const satisfies SystemStyleObject;

/**
 * Restores the resting underline inside a {@link HIDE_LINK_REST_UNDERLINE}
 * subtree. Links in running text keep the underline, since color alone does
 * not set them apart from the surrounding words.
 */
export const SHOW_LINK_REST_UNDERLINE = {
  '--link-rest-underline': 'initial',
} as const satisfies SystemStyleObject;

/**
 * Text-link color and underline. The inset shadow uses 40% of the link color
 * and becomes solid on hover. It runs beneath trailing icons without adding
 * height. The button recipe's `link` variant and Markdown prose links use
 * these styles. Inside {@link HIDE_LINK_REST_UNDERLINE} the resting underline
 * is transparent.
 *
 * The normal and hover underlines use `--link-color`, which lets the browser
 * interpolate their colors during the transition.
 */
export const LINK_STYLE = {
  '--link-color': 'colors.chart.categorical.1',
  color: 'var(--link-color)',
  boxShadow: underline(
    'var(--link-rest-underline, color-mix(in oklab, var(--link-color) 40%, transparent))',
  ),
  _hover: { boxShadow: underline('var(--link-color)') },
  _active: { boxShadow: underline('var(--link-color)') },
} as const satisfies SystemStyleObject;
