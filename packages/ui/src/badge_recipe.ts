import { defineRecipe } from '@chakra-ui/react';

/**
 * Badges default to the `sm` size. Dense rows can use `size="xs"`.
 *
 * The `surface` variant uses a tinted fill and muted inset border. The base
 * styles use medium-weight text and `sm` corners.
 *
 * The empty `variant.surface` entry only declares the key so the matching
 * `defaultVariants` type-checks; its styles come from Chakra's badge recipe via
 * the deep merge in `createSystem`.
 */
export const badgeRecipe = defineRecipe({
  variants: {
    // `px` lives on the size variant, not `base`: Chakra's `size` sets the
    // horizontal padding (`md` ships `px: "2"`) and variant styles beat `base`,
    // so base padding would be silently overridden. Set it here to win the merge.
    size: { sm: { px: 'sm' }, md: { px: 'md' } },
    variant: {
      surface: {},
      level: {
        bg: 'transparent',
        color: 'colorPalette.fg',
        borderRadius: 0,
        borderInlineStartWidth: '4px',
        borderInlineStartColor: 'colorPalette.solid',
        paddingInlineStart: 'sm',
      },
    },
  },
  base: {
    borderRadius: 'sm',
    fontWeight: 'medium',
  },
  defaultVariants: {
    size: 'sm',
    variant: 'surface',
  },
});
