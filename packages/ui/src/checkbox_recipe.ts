import { defineSlotRecipe } from '@chakra-ui/react';
import { checkboxAnatomy } from '@chakra-ui/react/anatomy';
import { PRIMARY_FILL, SECONDARY_FILL } from './filled_surface.ts';

const CHECKED = '&:is([data-state=checked], [data-state=indeterminate])';

/**
 * `primary` and `secondary` checkboxes, matching the button variants of the
 * same names. Both draw an empty box with the `secondary` button fill. When
 * checked or indeterminate, `secondary` keeps that fill and `primary` takes
 * the brand fill. Hovering the control or its label moves the fill half a
 * step toward its pressed color. `secondary` is the default.
 *
 * Checkboxes also default to `sm` (a 16px box) rather than Chakra's `md`
 * (20px), so the box sits in proportion to the 12px label.
 *
 * The empty `size.sm` entry only declares the key so `defaultVariants`
 * type-checks; the size styles come from Chakra's checkbox recipe via the
 * deep merge in `createSystem`.
 */
export const checkboxRecipe = defineSlotRecipe({
  slots: checkboxAnatomy.keys(),
  base: {
    label: {
      fontWeight: 'normal',
    },
  },
  variants: {
    variant: {
      primary: { control: { ...SECONDARY_FILL, [CHECKED]: PRIMARY_FILL } },
      secondary: { control: SECONDARY_FILL },
    },
    size: { sm: {} },
  },
  defaultVariants: {
    variant: 'secondary',
    size: 'sm',
  },
});
