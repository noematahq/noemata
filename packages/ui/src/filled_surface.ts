/**
 * Fills shared by the `primary` and `secondary` button and checkbox variants.
 * Each fill uses a translucent border and gradient, plus a 1px highlight on
 * its top edge. The border darkens the edge in light mode and lightens it in
 * dark mode. Hover blends the fill halfway toward its pressed color.
 */
const EDGE = {
  borderColor: { base: 'blackAlpha.200', _dark: 'whiteAlpha.200' },
  bgImage: 'linear-gradient(to bottom, {colors.whiteAlpha.200}, transparent)',
  boxShadow: 'inset 0 1px 0 {colors.whiteAlpha.300}',
} as const;

/** The brand fill: `brand.600`, whose white text clears WCAG AA (~5:1). */
export const PRIMARY_FILL = {
  ...EDGE,
  bgColor: 'brand.600',
  color: 'brand.contrast',
  _hover: { bgColor: 'color-mix(in oklab, {colors.brand.600}, {colors.brand.700})' },
  _active: { bgColor: 'brand.700' },
} as const;

/** The neutral fill: `bg.muted` with the text color. */
export const SECONDARY_FILL = {
  ...EDGE,
  bgColor: 'bg.muted',
  color: 'fg',
  _hover: { bgColor: 'color-mix(in oklab, {colors.bg.muted}, {colors.bg.emphasized})' },
  _active: { bgColor: 'bg.emphasized' },
} as const;
