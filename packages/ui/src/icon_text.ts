import type { ControlSize } from './control_height.ts';

const ICON_TEXT = {
  '2xs': { gap: '2xs', icon: '3' },
  xs: { gap: '2xs', icon: '3' },
  sm: { gap: 'xs', icon: '3.5' },
  md: { gap: 'xs', icon: '4' },
  lg: { gap: '1.5', icon: '4' },
  xl: { gap: '0.3125rem', icon: '4' },
  '2xl': { gap: '1.5', icon: '5' },
} as const satisfies Record<ControlSize, { gap: string; icon: string }>;

/**
 * Returns the text style, gap, and icon size for the given control size.
 * Buttons, links, and `@block/text` use these values at each size.
 */
export function iconTextStyle<S extends ControlSize>(size: S) {
  const { gap, icon } = ICON_TEXT[size];
  return { textStyle: size, gap, _icon: { width: icon, height: icon } };
}
