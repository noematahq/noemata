import type { SystemStyleObject } from '@chakra-ui/react';

/** Returns a color override for {@link LINK_STYLE}, including its underline. */
export function linkColorStyle(color: string): SystemStyleObject {
  return { '--link-color': `colors.${color}` };
}

const underline = (color: string) => `inset 0 -1px 0 ${color}`;

/**
 * Text-link color and underline. The inset shadow uses 40% of the link color
 * and becomes solid on hover. It runs beneath trailing icons without adding
 * height. The button recipe's `link` variant and Markdown prose links use
 * these styles.
 *
 * The normal and hover underlines use `--link-color`, which lets the browser
 * interpolate their colors during the transition.
 */
export const LINK_STYLE = {
  '--link-color': 'colors.chart.categorical.1',
  color: 'var(--link-color)',
  boxShadow: underline('color-mix(in oklab, var(--link-color) 40%, transparent)'),
  _hover: { boxShadow: underline('var(--link-color)') },
  _active: { boxShadow: underline('var(--link-color)') },
} as const satisfies SystemStyleObject;
