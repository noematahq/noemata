/** Control size names shared by buttons, inputs, comboboxes, and segment groups. */
export type ControlSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

/**
 * Control height per size, expressed as a `sizes` token on the 4px row grid.
 * Buttons, inputs, comboboxes, segment groups, and typeahead inputs use the
 * same height at each size.
 */
export const CONTROL_HEIGHT = {
  '2xs': '5', // 20px
  xs: '6', // 24px
  sm: '7', // 28px
  md: '8', // 32px
  lg: '9', // 36px
  xl: '10', // 40px
  '2xl': '12', // 48px
} as const satisfies Record<ControlSize, string>;
