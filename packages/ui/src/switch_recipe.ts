import { defineSlotRecipe } from '@chakra-ui/react';
import { switchAnatomy } from '@chakra-ui/react/anatomy';

const THUMB = {
  bgColor: 'white',
  // A hairline ring keeps the white thumb's edge visible on a light track.
  boxShadow: '0 0 0 1px {colors.blackAlpha.100}, {shadows.xs}',
} as const;

/**
 * Both variants use a `bg.emphasized` track when off. When on, `secondary`
 * uses a solid gray track and `primary` uses `brand.600`. Hovering the control
 * or its label mixes the track halfway with the next stronger shade.
 * `secondary` is the default.
 *
 * The default `sm` size uses a 28×14px track with a 10px thumb and a 12px label.
 */
export const switchRecipe = defineSlotRecipe({
  slots: switchAnatomy.keys(),
  base: {
    root: { gap: '2' },
    label: { fontWeight: 'normal', textStyle: 'sm', lineHeight: 'inherit' },
    control: {
      cursor: 'pointer',
      bgColor: 'bg.emphasized',
      _hover: {
        bgColor: 'color-mix(in oklab, {colors.bg.emphasized}, {colors.border.emphasized})',
      },
    },
    // Keep the 10px thumb inset 2px from the track edge. Chakra's default
    // `scale: 0.8` would draw it at 11.2px.
    thumb: {
      width: 'calc(var(--switch-height) - {spacing.1})',
      height: 'calc(var(--switch-height) - {spacing.1})',
      margin: '0.5',
      scale: '1',
      ...THUMB,
    },
  },
  variants: {
    variant: {
      primary: {
        control: {
          _checked: {
            bgColor: 'brand.600',
            _hover: { bgColor: 'color-mix(in oklab, {colors.brand.600}, {colors.brand.700})' },
          },
        },
        thumb: { _checked: THUMB },
      },
      secondary: {
        control: {
          _checked: {
            bgColor: 'gray.solid',
            _hover: { bgColor: 'color-mix(in oklab, {colors.gray.solid}, {colors.fg.muted})' },
          },
        },
        thumb: { _checked: { bgColor: 'gray.contrast' } },
      },
    },
    size: {
      sm: {
        root: {
          '--switch-width': 'sizes.7',
          '--switch-height': 'sizes.3.5',
        },
      },
    },
  },
  defaultVariants: {
    variant: 'secondary',
    size: 'sm',
  },
});
