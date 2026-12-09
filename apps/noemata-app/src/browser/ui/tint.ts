/**
 * Translucent fills for rows and buttons on tinted surfaces, such as
 * validation findings, and for the conflict actions. The fills use black in light mode and white in dark mode.
 */
export const TINT = {
  /** 4%: the hover of a row. */
  faint: { base: 'blackAlpha.50', _dark: 'whiteAlpha.50' },
  /** 6%: a button at rest. */
  soft: { base: 'blackAlpha.100', _dark: 'whiteAlpha.100' },
  /** 8%: a hovered button. */
  medium: { base: 'blackAlpha.200', _dark: 'whiteAlpha.200' },
  /** 16%: a pressed button. */
  strong: { base: 'blackAlpha.300', _dark: 'whiteAlpha.300' },
} as const;
