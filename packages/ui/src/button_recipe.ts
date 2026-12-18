import { defineRecipe } from '@chakra-ui/react';
import { CONTROL_HEIGHT } from './control_height.ts';
import { iconTextStyle } from './icon_text.ts';
import { PRIMARY_FILL, SECONDARY_FILL } from './filled_surface.ts';
import { LINK_STYLE } from './link_style.ts';

/**
 * Semantic emphasis variants layered on top of Chakra's built-in button
 * variants (`solid`/`subtle`/`surface`/`outline`/`ghost`/`plain`), which stay
 * available because this recipe is deep-merged with the default.
 *
 * - `primary`: the brand call-to-action — at most one per view (see the brand
 *   convention in `theme.ts`). Pins `colorPalette` to `brand`, so the fill,
 *   text contrast, and focus ring all resolve from the brand palette.
 * - `secondary`: its neutral companion — a subtle gray fill that recedes next
 *   to the primary without disappearing.
 * - `link`: text in the first chart color with an underline beneath the text
 *   and icon along the bottom edge. Its text size matches a button of the same
 *   size. A stretching flex row makes it as tall as the controls beside it, with
 *   the text centered. It has 4px of side padding
 *   and no fill. `@block/link` uses this variant. Markdown prose links share its
 *   color and underline without the padding.
 *
 * `tint` recolors `primary` and `secondary` for a button on a tinted surface,
 * such as a banner. The button's `colorPalette` prop names the surface
 * palette, which replaces `brand`. `subtle` is for a `colorPalette.subtle`
 * surface; `solid` is for a `colorPalette.solid` surface.
 */
/**
 * The height and minimum width of a button, which is square at its smallest,
 * and the text style, gap, and icon size of its size.
 */
function controlBox(size: keyof typeof CONTROL_HEIGHT) {
  return { h: CONTROL_HEIGHT[size], minW: CONTROL_HEIGHT[size], ...iconTextStyle(size) };
}

export const buttonRecipe = defineRecipe({
  // Denser default than Chakra's `md`; buttons that need more presence opt up
  // explicitly.
  defaultVariants: {
    size: 'sm',
  },
  base: {
    borderRadius: 'none',
    fontWeight: 'normal',
  },
  variants: {
    // Heights come from `CONTROL_HEIGHT`, the gap and icon size from
    // `iconTextStyle`. Padding is half of Chakra's.
    size: {
      '2xs': { ...controlBox('2xs'), px: 'xs' },
      xs: { ...controlBox('xs'), px: '0.3125rem' },
      sm: { ...controlBox('sm'), px: '0.4375rem' },
      md: { ...controlBox('md'), px: 'sm' },
      lg: { ...controlBox('lg'), px: '2.5' },
      xl: { ...controlBox('xl'), px: '2.5' },
      '2xl': { ...controlBox('2xl'), px: '3.5' },
    },
    tint: { subtle: {}, solid: {} },
    variant: {
      // `colorPalette` drives the focus ring.
      primary: { colorPalette: 'brand', ...PRIMARY_FILL },
      secondary: SECONDARY_FILL,
      // The text style comes from `size`, as for the other variants.
      link: {
        h: 'auto',
        minW: '0',
        maxW: 'full',
        px: 'xs',
        verticalAlign: 'baseline',
        whiteSpace: 'normal',
        bgColor: 'transparent',
        borderWidth: '0',
        ...LINK_STYLE,
      },
    },
  },
  compoundVariants: [
    {
      variant: 'primary',
      tint: 'subtle',
      css: {
        bgColor: 'colorPalette.solid',
        color: 'colorPalette.contrast',
        _hover: { bgColor: 'colorPalette.solid/90' },
        _active: { bgColor: 'colorPalette.solid/80' },
      },
    },
    {
      variant: 'secondary',
      tint: 'subtle',
      css: {
        bgColor: 'transparent',
        bgImage: 'none',
        boxShadow: 'none',
        color: 'colorPalette.fg',
        borderWidth: '1px',
        borderColor: 'colorPalette.muted',
        _hover: { bgColor: 'colorPalette.muted' },
        _active: { bgColor: 'colorPalette.muted' },
      },
    },
    {
      variant: 'primary',
      tint: 'solid',
      css: {
        bgColor: 'colorPalette.contrast',
        color: 'colorPalette.solid',
        _hover: { bgColor: 'colorPalette.contrast/90' },
        _active: { bgColor: 'colorPalette.contrast/80' },
      },
    },
    {
      variant: 'secondary',
      tint: 'solid',
      css: {
        bgColor: 'transparent',
        bgImage: 'none',
        boxShadow: 'none',
        color: 'colorPalette.contrast',
        borderWidth: '1px',
        borderColor: 'colorPalette.contrast/40',
        _hover: { bgColor: 'colorPalette.contrast/10' },
        _active: { bgColor: 'colorPalette.contrast/20' },
      },
    },
  ],
});
